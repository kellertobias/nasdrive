//! An interrupted transfer may close its handle and leave a readable header.
//! Check the most common end markers and declared payload sizes as well.
use super::Status;
use std::io::{Read, Seek, SeekFrom};

pub(super) fn check(mut file: std::fs::File) -> Result<(), Status> {
    let bad = Status::UNPROCESSABLE_ENTITY;
    let end = file.metadata().map_err(super::internal)?.len();
    let mut header = [0; 12];
    file.read_exact(&mut header).map_err(|_| bad)?;
    if &header[4..8] == b"ftyp" {
        // Do not return at moov/meta: a fast-start movie may have a complete
        // header before even the first byte of a multi-gigabyte mdat.
        let mut pos = 0u64;
        let mut has_data = false;
        for _ in 0..65536 {
            if pos == end {
                break;
            }
            file.seek(SeekFrom::Start(pos)).map_err(|_| bad)?;
            let mut word = [0; 4];
            let mut kind = [0; 4];
            file.read_exact(&mut word).map_err(|_| bad)?;
            file.read_exact(&mut kind).map_err(|_| bad)?;
            let (len, prefix) = match u32::from_be_bytes(word) {
                0 => (end - pos, 8),
                1 => {
                    let mut wide = [0; 8];
                    file.read_exact(&mut wide).map_err(|_| bad)?;
                    (u64::from_be_bytes(wide), 16)
                }
                n => (u64::from(n), 8),
            };
            if len < prefix || len > end - pos {
                return Err(bad);
            }
            has_data |= &kind == b"mdat" && len > prefix;
            pos += len;
        }
        if pos != end || !has_data {
            return Err(bad);
        }
    } else if &header[0..4] == b"RIFF" {
        let size = u32::from_le_bytes(header[4..8].try_into().unwrap());
        if u64::from(size) + 8 > end {
            return Err(bad);
        }
    } else if &header[..8] == b"\x89PNG\r\n\x1a\n" {
        // Skip large IDAT chunks, require a complete IEND. Permit trailers.
        let mut pos = 8;
        let mut data = false;
        for _ in 0..65536 {
            if end - pos < 12 {
                return Err(bad);
            }
            file.seek(SeekFrom::Start(pos)).map_err(|_| bad)?;
            let mut chunk = [0; 8];
            file.read_exact(&mut chunk).map_err(|_| bad)?;
            let length = u64::from(u32::from_be_bytes(chunk[..4].try_into().unwrap()));
            if length + 12 > end - pos {
                return Err(bad);
            }
            if &chunk[4..] == b"IEND" {
                let mut crc = [0; 4];
                file.read_exact(&mut crc).map_err(|_| bad)?;
                return if length == 0 && data && crc == [0xae, 0x42, 0x60, 0x82] {
                    Ok(())
                } else {
                    Err(bad)
                };
            }
            data |= &chunk[4..] == b"IDAT" && length > 0;
            pos += 12 + length;
        }
        return Err(bad);
    } else if header.starts_with(&[0xff, 0xd8]) {
        // Skip EXIF (which can itself contain a complete thumbnail). Only
        // accept an EOI after the primary image's Start of Scan.
        file.seek(SeekFrom::Start(2)).map_err(|_| bad)?;
        let mut stream = std::io::BufReader::new(file);
        for _ in 0..65536 {
            let mut marker = [0; 2];
            stream.read_exact(&mut marker).map_err(|_| bad)?;
            if marker[0] != 0xff {
                return Err(bad);
            }
            while marker[1] == 0xff {
                stream.read_exact(&mut marker[1..]).map_err(|_| bad)?;
            }
            let mut word = [0; 2];
            stream.read_exact(&mut word).map_err(|_| bad)?;
            let size = u16::from_be_bytes(word).checked_sub(2).ok_or(bad)?;
            stream.seek_relative(i64::from(size)).map_err(|_| bad)?;
            if marker[1] == 0xda {
                let mut buffer = [0; 16384];
                let mut ff = false;
                loop {
                    let n = stream.read(&mut buffer).map_err(|_| bad)?;
                    if n == 0 {
                        return Err(bad);
                    }
                    if (ff && buffer[0] == 0xd9)
                        || buffer[..n].windows(2).any(|p| p == [0xff, 0xd9])
                    {
                        return Ok(());
                    }
                    ff = buffer[n - 1] == 0xff;
                }
            }
        }
        return Err(bad);
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn rejects_partial_payloads_with_readable_headers() {
    fn accepts(bytes: &[u8]) -> bool {
        let t = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(t.path(), bytes).unwrap();
        check(t.reopen().unwrap()).is_ok()
    }
    for bytes in [
        &b"\xFF\xD8\xFF\xE1\0\x04\xFF\xD9\xFF\xDA\0\x02data\xFF\xD9"[..],
        &b"\0\0\0\x0cftypisom\0\0\0\x0cmdatdata"[..],
        &b"RIFF\x08\0\0\0WEBPdata"[..],
        &b"\x89PNG\r\n\x1a\n\0\0\0\x01IDATxaaaa\0\0\0\0IEND\xae\x42\x60\x82"[..],
    ] {
        assert!(accepts(bytes));
        assert!(!accepts(&bytes[..bytes.len() - 1]));
    }
}
