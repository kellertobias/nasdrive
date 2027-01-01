//! Hold a kernel read lease while staging and publishing. In particular,
//! a paused SMB writer can preserve size and timestamps for many minutes.
use super::Status;
use std::fs::File;
#[cfg(unix)]
use std::os::fd::AsRawFd;

pub(in crate::api::photos) struct Lease(File);

impl Lease {
    pub(in crate::api::photos) async fn acquire(file: &tokio::fs::File) -> Result<Self, Status> {
        let handle = file
            .try_clone()
            .await
            .map_err(super::internal)?
            .into_std()
            .await;
        tokio::task::spawn_blocking(move || Self::lock(handle))
            .await
            .map_err(super::internal)?
    }

    #[cfg(target_os = "linux")]
    fn lock(file: File) -> Result<Self, Status> {
        use std::{
            io,
            process::{Command, Stdio},
            sync::Once,
        };
        // Default SIGIO handling terminates the process. Poll F_GETLEASE
        // synchronously at the commit points instead of handling signals.
        static INIT: Once = Once::new();
        INIT.call_once(|| {
            // SAFETY: SIG_IGN is a valid disposition and installs no handler.
            unsafe { libc::signal(libc::SIGIO, libc::SIG_IGN) };
        });
        // SAFETY: this live, read-only descriptor stays open in Lease.
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_SETLEASE, libc::F_RDLCK) } < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::WouldBlock {
                return Err(Status::CONFLICT);
            }
            if err.kind() != io::ErrorKind::PermissionDenied {
                return Err(Status::SERVICE_UNAVAILABLE);
            }
            // Only a different owner requires the optional, narrowly scoped
            // helper. It cannot grant access to a file we couldn't open.
            let status = Command::new("/usr/local/libexec/nasdrive-read-lease")
                .stdin(file.try_clone().map_err(super::internal)?)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .env_clear()
                .status()
                .map_err(|_| Status::SERVICE_UNAVAILABLE)?;
            if !status.success() {
                return Err(Status::CONFLICT);
            }
        }
        let lease = Self(file);
        lease.check()?;
        Ok(lease)
    }

    #[cfg(not(target_os = "linux"))]
    fn lock(file: File) -> Result<Self, Status> {
        // Other Unix hosts support advisory locks for cooperating writers.
        #[cfg(unix)]
        // SAFETY: the live descriptor is retained until the guard drops.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) } != 0 {
            return Err(Status::CONFLICT);
        }
        Ok(Self(file))
    }

    pub(in crate::api::photos) fn check(&self) -> Result<(), Status> {
        #[cfg(target_os = "linux")]
        // SAFETY: F_GETLEASE takes no additional arguments. A pending
        // writer changes the result to F_UNLCK even before a forced break.
        if unsafe { libc::fcntl(self.0.as_raw_fd(), libc::F_GETLEASE) } != libc::F_RDLCK {
            return Err(Status::CONFLICT);
        }
        #[cfg(not(target_os = "linux"))]
        self.0.metadata().map_err(super::internal)?;
        Ok(())
    }
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn paused_writer_blocks_read_lease() {
    let source = tempfile::NamedTempFile::new().unwrap();
    let path = source.path().to_owned();
    assert!(matches!(
        Lease::lock(File::open(&path).unwrap()),
        Err(Status::CONFLICT)
    ));
    let _saved = source.into_temp_path();
    let lease = Lease::lock(File::open(&path).unwrap()).unwrap();
    lease.check().unwrap();
    use std::os::unix::fs::OpenOptionsExt;
    assert!(
        File::options()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(path)
            .is_err()
    );
    assert_eq!(lease.check(), Err(Status::CONFLICT));
}
