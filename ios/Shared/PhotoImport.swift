import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

struct PhotoImport {
    let parts: [String]
    let thumbnail: Data
    static func prepare(_ data: Data, fallback: Date) throws -> Self {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
            let type = CGImageSourceGetType(source) as String?,
            let ext = UTType(type)?.preferredFilenameExtension,
            ["jpg", "jpeg", "heic", "heif", "png", "webp", "gif", "tiff", "dng", "avif", "bmp"].contains(ext),
            let thumb = thumbnail(source)
        else { throw DriveError.invalid }
        let meta = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any]
        let exif = meta?[kCGImagePropertyExifDictionary as String] as? [String: Any]
        let stamp = exif?[kCGImagePropertyExifDateTimeOriginal as String] as? String
        let date = DateFormatter()
        date.locale = Locale(identifier: "en_US_POSIX")
        date.dateFormat = "yyyy:MM:dd HH:mm:ss"
        let taken = stamp.flatMap { date.date(from: $0) } ?? fallback
        date.dateFormat = "yyyy/MM/dd"
        let parts =
            date.string(from: taken).components(separatedBy: "/") + [
                data.hashString + "." + (ext == "jpeg" ? "jpg" : ext)
            ]
        return Self(parts: parts, thumbnail: thumb)
    }
    static func thumbnail(_ source: CGImageSource) -> Data? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 480,
            kCGImageSourceCreateThumbnailWithTransform: true,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            return nil
        }
        return UIImage(cgImage: image).jpegData(compressionQuality: 0.82)
    }
}
