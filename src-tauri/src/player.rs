//! Dynamic `libmpv` FFI audio playback engine for Windows and Linux.
//!
//! Loads `libmpv-2.dll` / `libmpv.so.2` dynamically at runtime via `libloading`, runs `mpv` in
//! pure audio-only mode (`vid=no`, `vo=null`), and bridges observed property changes (`time-pos`,
//! `duration`, `pause`) and lifecycle events (`ended`, `error`) onto Tauri frontend events on a
//! dedicated event thread.

use libloading::Library;
use serde::Serialize;
use std::ffi::{c_char, c_double, c_int, c_void, CStr, CString};
use std::path::PathBuf;
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

// libmpv C API constants verified from client.h
const MPV_FORMAT_FLAG: c_int = 3;
const MPV_FORMAT_DOUBLE: c_int = 5;

const MPV_EVENT_NONE: c_int = 0;
const MPV_EVENT_SHUTDOWN: c_int = 1;
const MPV_EVENT_START_FILE: c_int = 6;
const MPV_EVENT_END_FILE: c_int = 7;
const MPV_EVENT_FILE_LOADED: c_int = 8;
const MPV_EVENT_PROPERTY_CHANGE: c_int = 22;

const MPV_END_FILE_REASON_EOF: c_int = 0;
const MPV_END_FILE_REASON_ERROR: c_int = 4;

const OBS_TIME_POS: u64 = 1;
const OBS_DURATION: u64 = 2;
const OBS_PAUSE: u64 = 3;

#[repr(C)]
struct MpvEventProperty {
    name: *const c_char,
    format: c_int,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventEndFile {
    // Prefix fields identical across both libmpv1 and libmpv2 ABIs.
    reason: c_int,
    error: c_int,
}

#[repr(C)]
struct MpvEvent {
    event_id: c_int,
    error: c_int,
    reply_userdata: u64,
    data: *mut c_void,
}

type FnCreate = unsafe extern "C" fn() -> *mut c_void;
type FnInitialize = unsafe extern "C" fn(*mut c_void) -> c_int;
type FnTerminateDestroy = unsafe extern "C" fn(*mut c_void);
type FnSetOptionString = unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
type FnCommand = unsafe extern "C" fn(*mut c_void, *const *const c_char) -> c_int;
type FnSetPropertyString = unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
type FnSetProperty = unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int;
type FnObserveProperty = unsafe extern "C" fn(*mut c_void, u64, *const c_char, c_int) -> c_int;
type FnWaitEvent = unsafe extern "C" fn(*mut c_void, c_double) -> *mut MpvEvent;
type FnWakeup = unsafe extern "C" fn(*mut c_void);
type FnErrorString = unsafe extern "C" fn(c_int) -> *const c_char;

struct MpvApi {
    _lib: Library,
    create: FnCreate,
    initialize: FnInitialize,
    terminate_destroy: FnTerminateDestroy,
    set_option_string: FnSetOptionString,
    command: FnCommand,
    set_property_string: FnSetPropertyString,
    set_property: FnSetProperty,
    observe_property: FnObserveProperty,
    wait_event: FnWaitEvent,
    wakeup: FnWakeup,
    error_string: FnErrorString,
}

impl MpvApi {
    fn load() -> Result<(Self, String), String> {
        let mut candidates: Vec<PathBuf> = Vec::new();

        if let Ok(custom) = std::env::var("KAPOK_LIBMPV_PATH") {
            let p = PathBuf::from(&custom);
            if p.is_dir() {
                #[cfg(windows)]
                candidates.push(p.join("libmpv-2.dll"));
                #[cfg(not(windows))]
                {
                    candidates.push(p.join("libmpv.so.2"));
                    candidates.push(p.join("libmpv.so.1"));
                }
            } else {
                candidates.push(p);
            }
        }

        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                #[cfg(windows)]
                {
                    candidates.push(dir.join("libmpv-2.dll"));
                    candidates.push(dir.join("resources").join("libmpv-2.dll"));
                }
                #[cfg(not(windows))]
                {
                    candidates.push(dir.join("libmpv.so.2"));
                    candidates.push(dir.join("libmpv.so.1"));
                    candidates.push(dir.join("resources").join("libmpv.so.2"));
                    candidates.push(dir.join("resources").join("libmpv.so.1"));
                }
            }
        }

        #[cfg(windows)]
        {
            #[cfg(debug_assertions)]
            candidates.push(PathBuf::from(r"D:\libmpv\libmpv-2.dll"));
            candidates.push(PathBuf::from("libmpv-2.dll"));
        }
        #[cfg(not(windows))]
        {
            candidates.push(PathBuf::from("libmpv.so.2"));
            candidates.push(PathBuf::from("libmpv.so.1"));
            candidates.push(PathBuf::from("libmpv.so"));
        }

        let mut last_err = String::new();
        for cand in candidates {
            let label = cand.display().to_string();
            // Skip explicit non-existent paths quickly before asking OS loader
            if cand.is_absolute() && !cand.exists() {
                continue;
            }
            match unsafe { Library::new(&cand) } {
                Ok(lib) => match Self::resolve_symbols(lib) {
                    Ok(api) => return Ok((api, label)),
                    Err(err) => {
                        last_err = format!("{label}: {err}");
                    }
                },
                Err(err) => {
                    last_err = format!("{label}: {err}");
                }
            }
        }

        Err(if last_err.is_empty() {
            "libmpv library not found".to_string()
        } else {
            format!("Failed to load libmpv ({last_err})")
        })
    }

    fn resolve_symbols(lib: Library) -> Result<Self, String> {
        unsafe {
            let create = *lib.get::<FnCreate>(b"mpv_create\0").map_err(|e| e.to_string())?;
            let initialize = *lib.get::<FnInitialize>(b"mpv_initialize\0").map_err(|e| e.to_string())?;
            let terminate_destroy = *lib
                .get::<FnTerminateDestroy>(b"mpv_terminate_destroy\0")
                .map_err(|e| e.to_string())?;
            let set_option_string = *lib
                .get::<FnSetOptionString>(b"mpv_set_option_string\0")
                .map_err(|e| e.to_string())?;
            let command = *lib.get::<FnCommand>(b"mpv_command\0").map_err(|e| e.to_string())?;
            let set_property_string = *lib
                .get::<FnSetPropertyString>(b"mpv_set_property_string\0")
                .map_err(|e| e.to_string())?;
            let set_property = *lib
                .get::<FnSetProperty>(b"mpv_set_property\0")
                .map_err(|e| e.to_string())?;
            let observe_property = *lib
                .get::<FnObserveProperty>(b"mpv_observe_property\0")
                .map_err(|e| e.to_string())?;
            let wait_event = *lib
                .get::<FnWaitEvent>(b"mpv_wait_event\0")
                .map_err(|e| e.to_string())?;
            let wakeup = *lib.get::<FnWakeup>(b"mpv_wakeup\0").map_err(|e| e.to_string())?;
            let error_string = *lib
                .get::<FnErrorString>(b"mpv_error_string\0")
                .map_err(|e| e.to_string())?;

            Ok(Self {
                _lib: lib,
                create,
                initialize,
                terminate_destroy,
                set_option_string,
                command,
                set_property_string,
                set_property,
                observe_property,
                wait_event,
                wakeup,
                error_string,
            })
        }
    }

    fn err_text(&self, code: c_int) -> String {
        unsafe {
            let ptr = (self.error_string)(code);
            if ptr.is_null() {
                format!("mpv error {code}")
            } else {
                CStr::from_ptr(ptr).to_string_lossy().into_owned()
            }
        }
    }
}

struct MpvHandle {
    ctx: *mut c_void,
    api: Arc<MpvApi>,
    stop: Arc<AtomicBool>,
    desired_paused: Arc<AtomicBool>,
    event_thread: Option<thread::JoinHandle<()>>,
}

// mpv_handle API is documented thread-safe for distinct calls (single thread calls wait_event)
unsafe impl Send for MpvHandle {}
unsafe impl Sync for MpvHandle {}

impl MpvHandle {
    fn set_flag_prop(&self, name: &str, value: bool) -> Result<(), String> {
        let prop = CString::new(name).unwrap();
        let mut flag: c_int = if value { 1 } else { 0 };
        let rc = unsafe {
            (self.api.set_property)(
                self.ctx,
                prop.as_ptr(),
                MPV_FORMAT_FLAG,
                &mut flag as *mut _ as *mut c_void,
            )
        };
        if rc < 0 {
            return Err(format!("set {name} failed: {}", self.api.err_text(rc)));
        }
        Ok(())
    }

    fn set_double_prop(&self, name: &str, mut value: f64) -> Result<(), String> {
        let prop = CString::new(name).unwrap();
        let rc = unsafe {
            (self.api.set_property)(
                self.ctx,
                prop.as_ptr(),
                MPV_FORMAT_DOUBLE,
                &mut value as *mut _ as *mut c_void,
            )
        };
        if rc < 0 {
            return Err(format!("set {name} failed: {}", self.api.err_text(rc)));
        }
        Ok(())
    }

    fn set_string_prop(&self, name: &str, value: &str) -> Result<(), String> {
        let prop = CString::new(name).unwrap();
        let val = CString::new(value).map_err(|_| format!("Invalid {name} value containing NUL byte"))?;
        let rc = unsafe { (self.api.set_property_string)(self.ctx, prop.as_ptr(), val.as_ptr()) };
        if rc < 0 {
            return Err(format!("set {name} failed: {}", self.api.err_text(rc)));
        }
        Ok(())
    }

    fn run_command(&self, args: &[&str]) -> Result<(), String> {
        let c_args: Vec<CString> = args
            .iter()
            .map(|s| CString::new(*s).map_err(|_| "Invalid command argument containing NUL byte".to_string()))
            .collect::<Result<_, _>>()?;
        let mut ptrs: Vec<*const c_char> = c_args.iter().map(|c| c.as_ptr()).collect();
        ptrs.push(ptr::null());
        let rc = unsafe { (self.api.command)(self.ctx, ptrs.as_ptr()) };
        if rc < 0 {
            let cmd_name = args.first().copied().unwrap_or("command");
            return Err(format!("{cmd_name} failed: {}", self.api.err_text(rc)));
        }
        Ok(())
    }
}

impl Drop for MpvHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        unsafe {
            (self.api.wakeup)(self.ctx);
        }
        if let Some(handle) = self.event_thread.take() {
            let _ = handle.join();
        }
        unsafe {
            (self.api.terminate_destroy)(self.ctx);
        }
    }
}

/// Runtime availability report returned by `player_status`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerStatus {
    pub available: bool,
    pub loaded_from: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PositionPayload {
    position_sec: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DurationPayload {
    duration_sec: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StatePayload {
    is_playing: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct EndedPayload {
    reason: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorPayload {
    message: String,
}

#[derive(Clone, Copy)]
struct RawCtx(*mut c_void);
unsafe impl Send for RawCtx {}

/// Thread-safe façade around a lazily loaded `libmpv` playback instance.
pub struct MpvPlayer {
    handle: Mutex<Option<MpvHandle>>,
    status: PlayerStatus,
}

/// Forces the process-wide C numeric locale required by libmpv.
///
/// Tauri/GTK calls `setlocale(LC_ALL, "")` during startup, which makes `LC_NUMERIC` follow the
/// user's system locale (for example `en_US.UTF-8`). libmpv's `mpv_create()` rejects any
/// non-`"C"` numeric locale with "Non-C locale detected" and returns NULL, so the numeric locale
/// must be restored before creating the handle.
#[cfg(unix)]
fn ensure_c_numeric_locale() -> bool {
    use std::os::raw::{c_char, c_int};

    extern "C" {
        fn setlocale(category: c_int, locale: *const c_char) -> *mut c_char;
    }

    // `LC_NUMERIC` is 1 on glibc, musl, macOS and the BSDs.
    const LC_NUMERIC: c_int = 1;
    // SAFETY: `"C"` is a NUL-terminated static string; setlocale does not retain the pointer.
    let previous = unsafe { setlocale(LC_NUMERIC, b"C\0".as_ptr().cast()) };
    !previous.is_null()
}

impl MpvPlayer {
    /// Initializes `libmpv` and spawns the background event-dispatch thread.
    /// Never panics if `libmpv` is missing; unavailable state is reported via [`Self::status`].
    pub fn init(app: AppHandle) -> Self {
        match Self::create_handle(app) {
            Ok((handle, loaded_from)) => Self {
                handle: Mutex::new(Some(handle)),
                status: PlayerStatus {
                    available: true,
                    loaded_from: Some(loaded_from),
                    error: None,
                },
            },
            Err(err) => Self {
                handle: Mutex::new(None),
                status: PlayerStatus {
                    available: false,
                    loaded_from: None,
                    error: Some(err),
                },
            },
        }
    }

    fn create_handle(app: AppHandle) -> Result<(MpvHandle, String), String> {
        let (api, loaded_from) = MpvApi::load()?;
        let api = Arc::new(api);

        // Must run before `mpv_create`, which hard-fails when LC_NUMERIC is not "C".
        #[cfg(unix)]
        if !ensure_c_numeric_locale() {
            return Err("Failed to set LC_NUMERIC=C required by libmpv".to_string());
        }

        let ctx = unsafe { (api.create)() };
        if ctx.is_null() {
            return Err("mpv_create returned null".to_string());
        }

        // Pure audio-only mode per specification
        let options = [
            ("vid", "no"),
            ("vo", "null"),
            ("audio-display", "no"),
            ("idle", "yes"),
            ("keep-open", "no"),
            ("gapless-audio", "yes"),
            ("terminal", "no"),
            ("msg-level", "all=no"),
        ];
        for (k, v) in options {
            let ck = CString::new(k).unwrap();
            let cv = CString::new(v).unwrap();
            let rc = unsafe { (api.set_option_string)(ctx, ck.as_ptr(), cv.as_ptr()) };
            if rc < 0 {
                unsafe { (api.terminate_destroy)(ctx) };
                return Err(format!("Failed to set option {k}={v}: {}", api.err_text(rc)));
            }
        }
        // Optional flag that may be absent in trimmed audio-only libmpv builds
        {
            let ck = CString::new("ytdl").unwrap();
            let cv = CString::new("no").unwrap();
            let _ = unsafe { (api.set_option_string)(ctx, ck.as_ptr(), cv.as_ptr()) };
        }

        let rc = unsafe { (api.initialize)(ctx) };
        if rc < 0 {
            unsafe { (api.terminate_destroy)(ctx) };
            return Err(format!("mpv_initialize failed: {}", api.err_text(rc)));
        }

        // Observe core properties on the dedicated event thread
        for (id, prop, fmt) in [
            (OBS_TIME_POS, "time-pos", MPV_FORMAT_DOUBLE),
            (OBS_DURATION, "duration", MPV_FORMAT_DOUBLE),
            (OBS_PAUSE, "pause", MPV_FORMAT_FLAG),
        ] {
            let cp = CString::new(prop).unwrap();
            unsafe {
                (api.observe_property)(ctx, id, cp.as_ptr(), fmt);
            }
        }

        let stop = Arc::new(AtomicBool::new(false));
        let stop_clone = Arc::clone(&stop);
        let desired_paused = Arc::new(AtomicBool::new(false));
        let desired_paused_clone = Arc::clone(&desired_paused);
        let api_clone = Arc::clone(&api);
        let raw_ctx = RawCtx(ctx);

        let event_thread = thread::Builder::new()
            .name("kapok-mpv-events".into())
            .spawn(move || {
                let raw_ctx = raw_ctx;
                let mut last_pos_emit = Instant::now() - Duration::from_secs(1);
                let mut file_loaded = false;
                while !stop_clone.load(Ordering::SeqCst) {
                    let ev_ptr = unsafe { (api_clone.wait_event)(raw_ctx.0, 0.25) };
                    if ev_ptr.is_null() {
                        continue;
                    }
                    let ev = unsafe { &*ev_ptr };
                    match ev.event_id {
                        MPV_EVENT_NONE => continue,
                        MPV_EVENT_SHUTDOWN => break,
                        MPV_EVENT_START_FILE => {
                            file_loaded = false;
                        }
                        MPV_EVENT_FILE_LOADED => {
                            file_loaded = true;
                            if !desired_paused_clone.load(Ordering::SeqCst) {
                                let _ = app.emit("player://state", StatePayload { is_playing: true });
                            }
                        }
                        MPV_EVENT_END_FILE => {
                            let was_loaded = file_loaded;
                            file_loaded = false;
                            let reason = if !ev.data.is_null() {
                                unsafe { &*(ev.data as *const MpvEventEndFile) }
                            } else {
                                continue;
                            };
                            if reason.reason == MPV_END_FILE_REASON_EOF && was_loaded {
                                let _ = app.emit("player://ended", EndedPayload { reason: "eof".into() });
                            } else if reason.reason == MPV_END_FILE_REASON_ERROR {
                                let msg = api_clone.err_text(reason.error);
                                let _ = app.emit("player://error", ErrorPayload { message: msg });
                            }
                        }
                        MPV_EVENT_PROPERTY_CHANGE => {
                            if ev.data.is_null() {
                                continue;
                            }
                            let prop = unsafe { &*(ev.data as *const MpvEventProperty) };
                            if prop.data.is_null() {
                                continue;
                            }
                            match ev.reply_userdata {
                                OBS_TIME_POS if prop.format == MPV_FORMAT_DOUBLE && file_loaded => {
                                    let now = Instant::now();
                                    if now.duration_since(last_pos_emit) >= Duration::from_millis(50) {
                                        last_pos_emit = now;
                                        let pos = unsafe { *(prop.data as *const f64) };
                                        if pos.is_finite() {
                                            let _ = app.emit("player://position", PositionPayload { position_sec: pos.max(0.0) });
                                        }
                                    }
                                }
                                OBS_DURATION if prop.format == MPV_FORMAT_DOUBLE && file_loaded => {
                                    let dur = unsafe { *(prop.data as *const f64) };
                                    if dur.is_finite() && dur > 0.0 {
                                        let _ = app.emit("player://duration", DurationPayload { duration_sec: dur });
                                    }
                                }
                                OBS_PAUSE if prop.format == MPV_FORMAT_FLAG && file_loaded => {
                                    let paused = unsafe { *(prop.data as *const c_int) } != 0;
                                    let _ = app.emit("player://state", StatePayload { is_playing: !paused });
                                }
                                _ => {}
                            }
                        }
                        _ => {}
                    }
                }
            })
            .map_err(|e| format!("Failed to spawn mpv event thread: {e}"))?;

        Ok((
            MpvHandle {
                ctx,
                api,
                stop,
                desired_paused,
                event_thread: Some(event_thread),
            },
            loaded_from,
        ))
    }

    pub fn status(&self) -> PlayerStatus {
        self.status.clone()
    }

    fn with_handle<T>(&self, f: impl FnOnce(&MpvHandle) -> Result<T, String>) -> Result<T, String> {
        let guard = self.handle.lock().map_err(|_| "Player mutex poisoned".to_string())?;
        let h = guard
            .as_ref()
            .ok_or_else(|| self.status.error.clone().unwrap_or_else(|| "libmpv unavailable".into()))?;
        f(h)
    }

    /// Loads an audio file starting at `start_sec` (in seconds), optionally paused.
    pub fn load_at(&self, path: &str, start_sec: f64, paused: bool) -> Result<(), String> {
        self.with_handle(|h| {
            h.desired_paused.store(paused, Ordering::SeqCst);
            let _ = h.set_flag_prop("pause", paused);
            let start_val = if start_sec.is_finite() && start_sec > 0.05 {
                format!("{start_sec:.3}")
            } else {
                "none".to_string()
            };
            let _ = h.set_string_prop("start", &start_val);
            h.run_command(&["loadfile", path, "replace"])
        })
    }

    /// Sets the playback pause state and updates `desired_paused` to guard against load races.
    pub fn set_paused(&self, paused: bool) -> Result<(), String> {
        self.with_handle(|h| {
            h.desired_paused.store(paused, Ordering::SeqCst);
            h.set_flag_prop("pause", paused)
        })
    }

    /// Stops playback and releases the currently open media file handle.
    pub fn stop(&self) -> Result<(), String> {
        self.with_handle(|h| {
            h.desired_paused.store(true, Ordering::SeqCst);
            h.run_command(&["stop"])
        })
    }

    /// Seeks to an absolute timestamp in seconds (clamped to `>= 0.0`).
    pub fn seek(&self, position_sec: f64) -> Result<(), String> {
        self.with_handle(|h| {
            let safe_pos = if position_sec.is_finite() {
                position_sec.max(0.0)
            } else {
                0.0
            };
            let pos = format!("{safe_pos:.3}");
            h.run_command(&["seek", &pos, "absolute"])
        })
    }

    /// Applies UI logarithmic gain (`volume_db` in `-100..=0`) and mute flag to `libmpv`.
    pub fn set_volume(&self, volume_db: f64, muted: bool) -> Result<(), String> {
        self.with_handle(|h| {
            h.set_double_prop("volume", db_to_mpv_volume_pct(volume_db))?;
            h.set_string_prop("mute", if muted { "yes" } else { "no" })
        })
    }
}

/// Convert target acoustic gain in dB (-100..0) to mpv's cubic `volume` property (0..100).
/// mpv applies `linear_gain = (volume / 100)^3`, while `linear_gain = 10^(dB / 20)`.
/// Solving `(vol / 100)^3 = 10^(dB / 20)` yields `vol = 100 * 10^(dB / 60)`.
fn db_to_mpv_volume_pct(volume_db: f64) -> f64 {
    if !volume_db.is_finite() || volume_db <= -99.5 {
        return 0.0;
    }
    (10.0_f64.powf(volume_db / 60.0) * 100.0).clamp(0.0, 100.0)
}

#[cfg(test)]
mod tests {
    use super::db_to_mpv_volume_pct;

    #[test]
    fn volume_db_maps_accurately_to_mpv_cubic_scale() {
        assert_eq!(db_to_mpv_volume_pct(0.0), 100.0);
        assert_eq!(db_to_mpv_volume_pct(-100.0), 0.0);
        assert_eq!(db_to_mpv_volume_pct(f64::NAN), 0.0);

        // At slider 0.5, UI sends 40 * log10(0.5) ≈ -12.0412 dB -> linear gain 0.25 -> mpv pct ≈ 62.996
        let db_half = 40.0 * 0.5_f64.log10();
        let pct = db_to_mpv_volume_pct(db_half);
        let acoustic_gain = (pct / 100.0).powi(3);
        assert!((acoustic_gain - 0.25).abs() < 1e-6, "got gain {acoustic_gain}");
    }
}
