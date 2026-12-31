//! Zero-dependency recursive library folder watcher with change debouncing.
//!
//! - **Windows**: Uses native Win32 `FindFirstChangeNotificationW(..., bWatchSubtree = TRUE)` +
//!   `WaitForMultipleObjects` on a single background thread (zero idle CPU, instant OS wakeups,
//!   debounced 700ms so bulk album copies coalesce into one library scan).
//! - **Unix / Linux**: Lightweight recursive `(path, size, mtime)` fingerprint check on a
//!   background thread with `Condvar` wakeups and settle debouncing.

#[cfg(target_os = "windows")]
mod imp {
    use std::ffi::c_void;
    use std::path::Path;
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::Duration;

    const INVALID_HANDLE_VALUE: isize = -1;
    const INFINITE: u32 = 0xFFFF_FFFF;
    const WAIT_OBJECT_0: u32 = 0x0000_0000;
    const WAIT_TIMEOUT: u32 = 0x0000_0102;
    const MAX_WATCHED_DIRS: usize = 63; // MAXIMUM_WAIT_OBJECTS (64) minus 1 wake event
    const DEBOUNCE_MS: u32 = 700;
    #[cfg(not(test))]
    const REPROBE_MS: u32 = 5_000;
    #[cfg(test)]
    const REPROBE_MS: u32 = 250;

    const FILE_NOTIFY_CHANGE_FILE_NAME: u32 = 0x0000_0001;
    const FILE_NOTIFY_CHANGE_DIR_NAME: u32 = 0x0000_0002;
    const FILE_NOTIFY_CHANGE_SIZE: u32 = 0x0000_0008;
    const FILE_NOTIFY_CHANGE_LAST_WRITE: u32 = 0x0000_0010;
    const WATCH_FILTER: u32 = FILE_NOTIFY_CHANGE_FILE_NAME
        | FILE_NOTIFY_CHANGE_DIR_NAME
        | FILE_NOTIFY_CHANGE_SIZE
        | FILE_NOTIFY_CHANGE_LAST_WRITE;

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateEventW(
            lp_event_attributes: *const c_void,
            b_manual_reset: i32,
            b_initial_state: i32,
            lp_name: *const u16,
        ) -> isize;
        fn SetEvent(h_event: isize) -> i32;
        fn ResetEvent(h_event: isize) -> i32;
        fn CloseHandle(h_object: isize) -> i32;
        fn FindFirstChangeNotificationW(
            lp_path_name: *const u16,
            b_watch_subtree: i32,
            dw_notify_filter: u32,
        ) -> isize;
        fn FindNextChangeNotification(h_change_handle: isize) -> i32;
        fn FindCloseChangeNotification(h_change_handle: isize) -> i32;
        fn WaitForMultipleObjects(
            n_count: u32,
            lp_handles: *const isize,
            b_wait_all: i32,
            dw_milliseconds: u32,
        ) -> u32;
    }

    struct WakeEvent(isize);

    unsafe impl Send for WakeEvent {}
    unsafe impl Sync for WakeEvent {}

    impl WakeEvent {
        fn new() -> Self {
            let h = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
            Self(h)
        }

        fn signal(&self) {
            if self.0 != 0 {
                unsafe {
                    SetEvent(self.0);
                }
            }
        }

        fn reset(&self) {
            if self.0 != 0 {
                unsafe {
                    ResetEvent(self.0);
                }
            }
        }
    }

    impl Drop for WakeEvent {
        fn drop(&mut self) {
            if self.0 != 0 {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    struct Shared {
        paths: Vec<String>,
        dirty: bool,
        stop: bool,
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn close_folder_handles(handles: &mut Vec<isize>) {
        for h in handles.drain(1..) {
            if h != 0 && h != INVALID_HANDLE_VALUE {
                unsafe {
                    FindCloseChangeNotification(h);
                }
            }
        }
    }

    fn normalize_dir_key(raw: &str) -> String {
        raw.trim_end_matches(['\\', '/']).to_ascii_lowercase()
    }

    fn normalize_unique_paths(paths: &[String]) -> Vec<String> {
        let mut seen = Vec::new();
        let mut unique = Vec::new();
        for raw in paths {
            if unique.len() >= MAX_WATCHED_DIRS {
                break;
            }
            let norm = normalize_dir_key(raw);
            if norm.is_empty() || seen.contains(&norm) {
                continue;
            }
            seen.push(norm);
            unique.push(raw.clone());
        }
        unique
    }

    fn attach_missing_handles(
        handles: &mut Vec<isize>,
        active_paths: &mut Vec<String>,
        desired_paths: &[String],
    ) -> bool {
        let mut attached_any = false;
        for raw in desired_paths {
            if handles.len() > MAX_WATCHED_DIRS {
                break;
            }
            let key = normalize_dir_key(raw);
            if active_paths.iter().any(|p| normalize_dir_key(p) == key) {
                continue;
            }
            if !Path::new(raw).is_dir() {
                continue;
            }
            let wide = to_wide(raw);
            let h = unsafe { FindFirstChangeNotificationW(wide.as_ptr(), 1, WATCH_FILTER) };
            if h != 0 && h != INVALID_HANDLE_VALUE {
                handles.push(h);
                active_paths.push(raw.clone());
                attached_any = true;
            }
        }
        attached_any
    }

    fn rebuild_handles(
        handles: &mut Vec<isize>,
        active_paths: &mut Vec<String>,
        desired_paths: &mut Vec<String>,
        paths: &[String],
    ) {
        close_folder_handles(handles);
        active_paths.clear();
        *desired_paths = normalize_unique_paths(paths);
        let _ = attach_missing_handles(handles, active_paths, desired_paths);
    }

    pub struct LibraryWatcher {
        shared: Arc<Mutex<Shared>>,
        wake: Arc<WakeEvent>,
    }

    impl LibraryWatcher {
        pub fn new<F>(on_change: F) -> Self
        where
            F: Fn() + Send + Sync + 'static,
        {
            let shared = Arc::new(Mutex::new(Shared {
                paths: Vec::new(),
                dirty: false,
                stop: false,
            }));
            let wake = Arc::new(WakeEvent::new());

            let shared_bg = Arc::clone(&shared);
            let wake_bg = Arc::clone(&wake);

            if wake.0 != 0 {
                let _ = thread::Builder::new()
                    .name("kapok-lib-watcher".into())
                    .spawn(move || {
                        let mut handles = vec![wake_bg.0];
                        let mut active_paths: Vec<String> = Vec::new();
                        let mut desired_paths: Vec<String> = Vec::new();
                        let mut pending_emit = false;

                        loop {
                            let next_paths = {
                                let Ok(mut guard) = shared_bg.lock() else {
                                    break;
                                };
                                if guard.stop {
                                    break;
                                }
                                wake_bg.reset();
                                if guard.dirty {
                                    guard.dirty = false;
                                    Some(guard.paths.clone())
                                } else {
                                    None
                                }
                            };

                            if let Some(paths) = next_paths {
                                rebuild_handles(
                                    &mut handles,
                                    &mut active_paths,
                                    &mut desired_paths,
                                    &paths,
                                );
                                pending_emit = false;
                            }

                            let has_missing_roots = active_paths.len() < desired_paths.len();
                            let timeout = if pending_emit {
                                DEBOUNCE_MS
                            } else if has_missing_roots {
                                REPROBE_MS
                            } else {
                                INFINITE
                            };
                            let rc = unsafe {
                                WaitForMultipleObjects(
                                    handles.len() as u32,
                                    handles.as_ptr(),
                                    0,
                                    timeout,
                                )
                            };

                            if rc == WAIT_TIMEOUT {
                                if pending_emit {
                                    pending_emit = false;
                                    on_change();
                                } else if has_missing_roots
                                    && attach_missing_handles(
                                        &mut handles,
                                        &mut active_paths,
                                        &desired_paths,
                                    )
                                {
                                    // A previously missing/unmounted root reappeared; notify UI to rescan.
                                    pending_emit = true;
                                }
                            } else if rc == WAIT_OBJECT_0 {
                                // Woken by set_paths or Drop; loop handles state cleanly.
                                continue;
                            } else if rc > WAIT_OBJECT_0
                                && ((rc - WAIT_OBJECT_0) as usize) < handles.len()
                            {
                                let idx = (rc - WAIT_OBJECT_0) as usize;
                                let ok = unsafe { FindNextChangeNotification(handles[idx]) };
                                if ok == 0 {
                                    // Watched root removed/unmounted; close invalid handle to avoid hot loop
                                    // and let the reprobe path re-attach automatically if it returns later.
                                    let dead = handles.remove(idx);
                                    if idx > 0 && idx - 1 < active_paths.len() {
                                        active_paths.remove(idx - 1);
                                    }
                                    unsafe {
                                        FindCloseChangeNotification(dead);
                                    }
                                }
                                pending_emit = true;
                            } else {
                                // Defensive backoff on unexpected WaitForMultipleObjects failure.
                                thread::sleep(Duration::from_millis(400));
                            }
                        }

                        close_folder_handles(&mut handles);
                    });
            }

            Self { shared, wake }
        }

        pub fn set_paths(&self, paths: Vec<String>) {
            if let Ok(mut guard) = self.shared.lock() {
                if guard.paths == paths {
                    return;
                }
                guard.paths = paths;
                guard.dirty = true;
            }
            self.wake.signal();
        }
    }

    impl Drop for LibraryWatcher {
        fn drop(&mut self) {
            if let Ok(mut guard) = self.shared.lock() {
                guard.stop = true;
            }
            self.wake.signal();
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use std::fs;
    use std::path::Path;
    use std::sync::{Arc, Condvar, Mutex};
    use std::thread;
    use std::time::{Duration, UNIX_EPOCH};

    const POLL_INTERVAL: Duration = Duration::from_millis(2500);
    const SETTLE_DELAY: Duration = Duration::from_millis(600);
    const MAX_DEPTH: usize = 16;

    struct Shared {
        paths: Vec<String>,
        version: u64,
        stop: bool,
    }

    const EXTRA_WATCH_EXTS: &[&str] = &["lrc", "txt", "jpg", "jpeg", "png", "webp"];

    fn is_relevant_library_file(path: &Path) -> bool {
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            return false;
        };
        crate::library::AUDIO_EXTS
            .iter()
            .chain(EXTRA_WATCH_EXTS.iter())
            .any(|cand| ext.eq_ignore_ascii_case(cand))
    }

    fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
        for &b in bytes {
            *hash ^= b as u64;
            *hash = hash.wrapping_mul(0x1000_0000_01b3);
        }
    }

    fn mix64(mut x: u64) -> u64 {
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        x ^ (x >> 31)
    }

    #[derive(Default, PartialEq, Eq)]
    struct DirFingerprint {
        sum: u64,
        xor: u64,
        count: u64,
    }

    impl DirFingerprint {
        fn record(&mut self, path: &Path, len: u64, mtime_nanos: u128) {
            let mut h: u64 = 0xcbf2_9ce4_8422_2325;
            fnv1a_update(&mut h, path.as_os_str().as_encoded_bytes());
            fnv1a_update(&mut h, &len.to_le_bytes());
            fnv1a_update(&mut h, &mtime_nanos.to_le_bytes());
            let mixed = mix64(h);
            self.sum = self.sum.wrapping_add(mixed);
            self.xor ^= mixed.rotate_left(17);
            self.count = self.count.wrapping_add(1);
        }
    }

    fn fingerprint_dir(dir: &Path, depth: usize, acc: &mut DirFingerprint) {
        if depth > MAX_DEPTH {
            return;
        }
        let Ok(read_dir) = fs::read_dir(dir) else {
            return;
        };
        for entry in read_dir.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            let mtime_nanos = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            if meta.is_dir() {
                acc.record(&path, 0, mtime_nanos);
                fingerprint_dir(&path, depth + 1, acc);
            } else if meta.is_file() && is_relevant_library_file(&path) {
                acc.record(&path, meta.len(), mtime_nanos);
            }
        }
    }

    fn compute_fingerprint(paths: &[String]) -> DirFingerprint {
        let mut acc = DirFingerprint::default();
        for p in paths {
            let root = Path::new(p);
            if root.is_dir() {
                acc.record(root, 0, 0);
                fingerprint_dir(root, 0, &mut acc);
            }
        }
        acc
    }

    pub struct LibraryWatcher {
        state: Arc<(Mutex<Shared>, Condvar)>,
    }

    impl LibraryWatcher {
        pub fn new<F>(on_change: F) -> Self
        where
            F: Fn() + Send + Sync + 'static,
        {
            let state = Arc::new((
                Mutex::new(Shared {
                    paths: Vec::new(),
                    version: 0,
                    stop: false,
                }),
                Condvar::new(),
            ));
            let bg = Arc::clone(&state);

            let _ = thread::Builder::new()
                .name("kapok-lib-watcher".into())
                .spawn(move || {
                    let (lock, cvar) = &*bg;
                    let mut last_version = 0u64;
                    let mut last_fp: Option<DirFingerprint> = None;
                    let mut pending = false;

                    loop {
                        let (paths, version) = {
                            let Ok(mut guard) = lock.lock() else {
                                break;
                            };
                            if guard.stop {
                                break;
                            }
                            if guard.version == last_version {
                                let wait = if guard.paths.is_empty() {
                                    Duration::from_secs(3600)
                                } else if pending {
                                    SETTLE_DELAY
                                } else {
                                    POLL_INTERVAL
                                };
                                let res = cvar.wait_timeout(guard, wait);
                                guard = match res {
                                    Ok((g, _)) => g,
                                    Err(_) => break,
                                };
                                if guard.stop {
                                    break;
                                }
                            }
                            (guard.paths.clone(), guard.version)
                        };

                        if version != last_version {
                            last_version = version;
                            last_fp = if paths.is_empty() {
                                None
                            } else {
                                Some(compute_fingerprint(&paths))
                            };
                            pending = false;
                            continue;
                        }

                        if paths.is_empty() {
                            continue;
                        }

                        let fp = compute_fingerprint(&paths);
                        if last_fp.as_ref() != Some(&fp) {
                            last_fp = Some(fp);
                            pending = true;
                        } else if pending {
                            pending = false;
                            on_change();
                        }
                    }
                });

            Self { state }
        }

        pub fn set_paths(&self, paths: Vec<String>) {
            let (lock, cvar) = &*self.state;
            if let Ok(mut guard) = lock.lock() {
                if guard.paths == paths {
                    return;
                }
                guard.paths = paths;
                guard.version = guard.version.wrapping_add(1);
                cvar.notify_one();
            }
        }
    }

    impl Drop for LibraryWatcher {
        fn drop(&mut self) {
            let (lock, cvar) = &*self.state;
            if let Ok(mut guard) = lock.lock() {
                guard.stop = true;
                cvar.notify_one();
            }
        }
    }
}

pub use imp::LibraryWatcher;

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn watcher_detects_nested_file_add_and_delete() {
        let root = std::env::temp_dir().join(format!("kapok_watch_test_{}", std::process::id()));
        let nested = root.join("AlbumA");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&nested).unwrap();

        let (tx, rx) = mpsc::channel();
        let watcher = LibraryWatcher::new(move || {
            let _ = tx.send(());
        });
        watcher.set_paths(vec![root.to_string_lossy().into_owned()]);
        std::thread::sleep(Duration::from_millis(120));

        let file = nested.join("01 - New Track.flac");
        fs::write(&file, b"dummy audio bytes").unwrap();
        rx.recv_timeout(Duration::from_secs(8))
            .expect("watcher should notify after adding a nested file");

        fs::remove_file(&file).unwrap();
        rx.recv_timeout(Duration::from_secs(8))
            .expect("watcher should notify after deleting a nested file");

        drop(watcher);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn watcher_reattaches_when_missing_root_appears() {
        let root = std::env::temp_dir().join(format!("kapok_watch_reattach_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);

        let (tx, rx) = mpsc::channel();
        let watcher = LibraryWatcher::new(move || {
            let _ = tx.send(());
        });
        watcher.set_paths(vec![root.to_string_lossy().into_owned()]);
        std::thread::sleep(Duration::from_millis(120));

        fs::create_dir_all(&root).unwrap();
        rx.recv_timeout(Duration::from_secs(8))
            .expect("watcher should notify once a previously missing root directory appears");

        let file = root.join("02 - Reappeared.flac");
        fs::write(&file, b"audio").unwrap();
        rx.recv_timeout(Duration::from_secs(8))
            .expect("watcher should continue monitoring files inside the reattached root");

        drop(watcher);
        let _ = fs::remove_dir_all(&root);
    }
}
