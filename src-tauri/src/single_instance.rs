//! Zero-dependency, socket-free (on Windows) single-instance lock and CLI path forwarding.
//!
//! - **Windows**: Uses a session-local Win32 Named Mutex (`Local\<id>`) plus a local-only Named
//!   Pipe (`\\.\pipe\<id>.ipc` with `PIPE_REJECT_REMOTE_CLIENTS`) so no TCP/UDP sockets are opened
//!   and host firewalls never prompt.
//! - **Unix / Linux**: Uses a user-private (`0600`) Unix domain socket under `$XDG_RUNTIME_DIR`
//!   (falling back to `/tmp`).

const MAX_IPC_PAYLOAD_BYTES: usize = 256 * 1024;

#[cfg(target_os = "windows")]
mod imp {
    use super::MAX_IPC_PAYLOAD_BYTES;
    use std::ffi::c_void;
    use std::thread;
    use std::time::Duration;

    const ERROR_ALREADY_EXISTS: u32 = 183;
    const ERROR_PIPE_CONNECTED: u32 = 535;
    const INVALID_HANDLE_VALUE: isize = -1;
    const PIPE_ACCESS_INBOUND: u32 = 0x0000_0001;
    const PIPE_TYPE_BYTE: u32 = 0x0000_0000;
    const PIPE_READMODE_BYTE: u32 = 0x0000_0000;
    const PIPE_WAIT: u32 = 0x0000_0000;
    const PIPE_REJECT_REMOTE_CLIENTS: u32 = 0x0000_0008;
    const PIPE_UNLIMITED_INSTANCES: u32 = 255;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const OPEN_EXISTING: u32 = 3;
    const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(
            lp_mutex_attributes: *const c_void,
            b_initial_owner: i32,
            lp_name: *const u16,
        ) -> isize;
        fn GetLastError() -> u32;
        fn CloseHandle(h_object: isize) -> i32;
        fn CreateNamedPipeW(
            lp_name: *const u16,
            dw_open_mode: u32,
            dw_pipe_mode: u32,
            n_max_instances: u32,
            n_out_buffer_size: u32,
            n_in_buffer_size: u32,
            n_default_time_out: u32,
            lp_security_attributes: *const c_void,
        ) -> isize;
        fn ConnectNamedPipe(h_named_pipe: isize, lp_overlapped: *mut c_void) -> i32;
        fn DisconnectNamedPipe(h_named_pipe: isize) -> i32;
        fn WaitNamedPipeW(lp_named_pipe_name: *const u16, n_time_out: u32) -> i32;
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: u32,
            dw_share_mode: u32,
            lp_security_attributes: *const c_void,
            dw_creation_disposition: u32,
            dw_flags_and_attributes: u32,
            h_template_file: isize,
        ) -> isize;
        fn ReadFile(
            h_file: isize,
            lp_buffer: *mut u8,
            n_number_of_bytes_to_read: u32,
            lp_number_of_bytes_read: *mut u32,
            lp_overlapped: *mut c_void,
        ) -> i32;
        fn WriteFile(
            h_file: isize,
            lp_buffer: *const u8,
            n_number_of_bytes_to_write: u32,
            lp_number_of_bytes_written: *mut u32,
            lp_overlapped: *mut c_void,
        ) -> i32;
        fn FlushFileBuffers(h_file: isize) -> i32;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub struct InstanceLock {
        mutex_handle: isize,
        pipe_name: String,
    }

    pub struct SingleInstanceGuard {
        mutex_handle: isize,
    }

    // Kernel handles are process-global integers safe to drop from any thread.
    unsafe impl Send for InstanceLock {}
    unsafe impl Sync for InstanceLock {}
    unsafe impl Send for SingleInstanceGuard {}
    unsafe impl Sync for SingleInstanceGuard {}

    impl Drop for InstanceLock {
        fn drop(&mut self) {
            if self.mutex_handle != 0 && self.mutex_handle != INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(self.mutex_handle);
                }
            }
        }
    }

    impl Drop for SingleInstanceGuard {
        fn drop(&mut self) {
            if self.mutex_handle != 0 && self.mutex_handle != INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(self.mutex_handle);
                }
            }
        }
    }

    fn create_pipe_instance(pipe_wide: &[u16]) -> isize {
        unsafe {
            CreateNamedPipeW(
                pipe_wide.as_ptr(),
                PIPE_ACCESS_INBOUND,
                PIPE_TYPE_BYTE
                    | PIPE_READMODE_BYTE
                    | PIPE_WAIT
                    | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                0,
                65_536,
                0,
                std::ptr::null(),
            )
        }
    }

    fn forward_to_pipe(pipe_name: &str, paths: &[String]) {
        let Ok(payload) = serde_json::to_vec(paths) else {
            return;
        };
        if payload.len() > MAX_IPC_PAYLOAD_BYTES {
            return;
        }
        let wide = to_wide(pipe_name);
        for attempt in 0..12 {
            let handle = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    GENERIC_WRITE,
                    0,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    FILE_ATTRIBUTE_NORMAL,
                    0,
                )
            };
            if handle != INVALID_HANDLE_VALUE && handle != 0 {
                let mut offset = 0;
                while offset < payload.len() {
                    let mut written: u32 = 0;
                    let chunk = &payload[offset..];
                    let ok = unsafe {
                        WriteFile(
                            handle,
                            chunk.as_ptr(),
                            chunk.len() as u32,
                            &mut written,
                            std::ptr::null_mut(),
                        )
                    };
                    if ok == 0 || written == 0 {
                        break;
                    }
                    offset += written as usize;
                }
                unsafe {
                    FlushFileBuffers(handle);
                    CloseHandle(handle);
                }
                return;
            }
            if attempt < 11 {
                let waited = unsafe { WaitNamedPipeW(wide.as_ptr(), 150) };
                if waited == 0 {
                    thread::sleep(Duration::from_millis(80));
                }
            }
        }
    }

    pub fn acquire_or_forward(app_id: &str, paths: &[String]) -> Option<InstanceLock> {
        let mutex_wide = to_wide(&format!("Local\\{app_id}.single_instance"));
        let pipe_name = format!("\\\\.\\pipe\\{app_id}.ipc");

        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, mutex_wide.as_ptr()) };
        if handle == 0 {
            // Fail-open so a restricted environment never blocks launching the app.
            return Some(InstanceLock {
                mutex_handle: 0,
                pipe_name,
            });
        }
        let last_err = unsafe { GetLastError() };
        if last_err == ERROR_ALREADY_EXISTS {
            unsafe {
                CloseHandle(handle);
            }
            forward_to_pipe(&pipe_name, paths);
            return None;
        }
        Some(InstanceLock {
            mutex_handle: handle,
            pipe_name,
        })
    }

    impl InstanceLock {
        pub fn start_listener<F>(mut self, on_message: F) -> SingleInstanceGuard
        where
            F: Fn(Vec<String>) + Send + 'static,
        {
            let mutex_handle = self.mutex_handle;
            self.mutex_handle = 0;
            let pipe_wide = to_wide(&self.pipe_name);
            let _ = thread::Builder::new()
                .name("kapok-ipc-listener".into())
                .spawn(move || {
                    let mut pipe = create_pipe_instance(&pipe_wide);
                    loop {
                        if pipe == INVALID_HANDLE_VALUE || pipe == 0 {
                            thread::sleep(Duration::from_millis(250));
                            pipe = create_pipe_instance(&pipe_wide);
                            continue;
                        }

                        let connected = unsafe { ConnectNamedPipe(pipe, std::ptr::null_mut()) };
                        let ok =
                            connected != 0 || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;

                        // Pre-create the replacement listening pipe before draining and closing
                        // the connected instance so simultaneous launches never see a missing pipe.
                        let next_pipe = create_pipe_instance(&pipe_wide);

                        if ok {
                            let mut buf = Vec::new();
                            let mut chunk = [0u8; 4096];
                            while buf.len() < MAX_IPC_PAYLOAD_BYTES {
                                let mut read: u32 = 0;
                                let res = unsafe {
                                    ReadFile(
                                        pipe,
                                        chunk.as_mut_ptr(),
                                        chunk.len() as u32,
                                        &mut read,
                                        std::ptr::null_mut(),
                                    )
                                };
                                if res == 0 || read == 0 {
                                    break;
                                }
                                let take = (read as usize).min(MAX_IPC_PAYLOAD_BYTES - buf.len());
                                buf.extend_from_slice(&chunk[..take]);
                            }
                            if let Ok(paths) = serde_json::from_slice::<Vec<String>>(&buf) {
                                on_message(paths);
                            }
                        }

                        unsafe {
                            DisconnectNamedPipe(pipe);
                            CloseHandle(pipe);
                        }
                        pipe = next_pipe;
                    }
                });

            SingleInstanceGuard { mutex_handle }
        }
    }
}

#[cfg(unix)]
mod imp {
    use super::MAX_IPC_PAYLOAD_BYTES;
    use std::ffi::c_int;
    use std::fs::{self, OpenOptions};
    use std::io::{Read, Write};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::io::AsRawFd;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::thread;

    const LOCK_EX: c_int = 2;
    const LOCK_UN: c_int = 8;

    extern "C" {
        fn flock(fd: c_int, operation: c_int) -> c_int;
    }

    /// Exclusive advisory file lock guarding connect-or-bind so simultaneous launches on Linux
    /// never race to unlink each other's newly bound Unix socket.
    struct FileLockGuard {
        file: fs::File,
    }

    impl FileLockGuard {
        fn acquire(path: &Path) -> Option<Self> {
            let file = OpenOptions::new()
                .create(true)
                .truncate(false)
                .read(true)
                .write(true)
                .open(path)
                .ok()?;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
            if unsafe { flock(file.as_raw_fd(), LOCK_EX) } == 0 {
                Some(Self { file })
            } else {
                None
            }
        }
    }

    impl Drop for FileLockGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = flock(self.file.as_raw_fd(), LOCK_UN);
            }
        }
    }

    pub struct InstanceLock {
        listener: Option<UnixListener>,
        sock_path: PathBuf,
    }

    pub struct SingleInstanceGuard {
        sock_path: PathBuf,
    }

    impl Drop for SingleInstanceGuard {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.sock_path);
        }
    }

    fn socket_path(app_id: &str) -> PathBuf {
        if let Ok(runtime) = std::env::var("XDG_RUNTIME_DIR") {
            let dir = PathBuf::from(runtime);
            if dir.is_dir() {
                return dir.join(format!("{app_id}.sock"));
            }
        }
        let user = std::env::var("USER").unwrap_or_else(|_| "user".into());
        std::env::temp_dir().join(format!("{app_id}.{user}.sock"))
    }

    pub fn acquire_or_forward(app_id: &str, paths: &[String]) -> Option<InstanceLock> {
        let sock_path = socket_path(app_id);
        let lock_path = sock_path.with_extension("lock");
        let _lock = FileLockGuard::acquire(&lock_path);

        if let Ok(mut stream) = UnixStream::connect(&sock_path) {
            if let Ok(payload) = serde_json::to_vec(paths) {
                let _ = stream.write_all(&payload);
                let _ = stream.flush();
            }
            return None;
        }
        let _ = fs::remove_file(&sock_path);
        match UnixListener::bind(&sock_path) {
            Ok(listener) => {
                let _ = fs::set_permissions(&sock_path, fs::Permissions::from_mode(0o600));
                Some(InstanceLock {
                    listener: Some(listener),
                    sock_path,
                })
            }
            Err(_) => Some(InstanceLock {
                listener: None,
                sock_path,
            }),
        }
    }

    impl InstanceLock {
        pub fn start_listener<F>(self, on_message: F) -> SingleInstanceGuard
        where
            F: Fn(Vec<String>) + Send + 'static,
        {
            if let Some(listener) = self.listener {
                let _ = thread::Builder::new()
                    .name("kapok-ipc-listener".into())
                    .spawn(move || {
                        for stream in listener.incoming().flatten() {
                            let mut buf = Vec::new();
                            let _ = stream
                                .take(MAX_IPC_PAYLOAD_BYTES as u64)
                                .read_to_end(&mut buf);
                            if let Ok(paths) = serde_json::from_slice::<Vec<String>>(&buf) {
                                on_message(paths);
                            }
                        }
                    });
            }
            SingleInstanceGuard {
                sock_path: self.sock_path,
            }
        }
    }
}

pub use imp::{acquire_or_forward, SingleInstanceGuard};

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn secondary_instance_forwards_paths_to_primary() {
        let id = format!("io.github.meeloshi.kapok.test.{}", std::process::id());
        let primary = acquire_or_forward(&id, &[]).expect("first instance must acquire lock");

        let (tx, rx) = mpsc::channel();
        let _guard = primary.start_listener(move |paths| {
            let _ = tx.send(paths);
        });
        // Give listener thread a moment to create its pipe / socket accept loop.
        std::thread::sleep(Duration::from_millis(60));

        let sent = vec!["H:\\Music\\示例曲目.flac".to_string()];
        let secondary = acquire_or_forward(&id, &sent);
        assert!(secondary.is_none(), "second instance must detect primary and forward");

        let received = rx
            .recv_timeout(Duration::from_secs(3))
            .expect("primary must receive forwarded paths");
        assert_eq!(received, sent);
    }
}
