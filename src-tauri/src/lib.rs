//! Tauri application bootstrap and IPC command layer for Kapok.
//!
//! Owns shared `AppState` (`libmpv` player handle, cache/data directories, single-instance CLI
//! file queue, window geometry, and tray close policy) and dispatches all blocking I/O and audio
//! FFI commands onto Tokio's blocking thread pool so the WebView UI thread never stalls.

mod library;
mod player;
mod single_instance;
mod storage;
mod watcher;
mod waveform;

use library::{
    load_lyrics_from_file, load_track_lyrics, move_track_to_folder as move_track_to_folder_impl,
    read_track_tags as read_track_tags_impl, save_track_tags as save_track_tags_impl,
    scan_paths as scan_paths_impl, LyricLine, ScanResult, TrackDto, TrackTagUpdate,
    TrackTagsDetail,
};
use player::{MpvPlayer, PlayerStatus};
use serde::Serialize;
use sha2::{Digest, Sha256};
use single_instance::SingleInstanceGuard;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;
use storage::{
    collect_cli_media_paths, load_resume_json, load_state_json, load_window_geometry,
    peek_saved_lang, save_resume_json, save_state_json, save_window_geometry, WindowGeometry,
};
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow, WindowEvent};
use watcher::LibraryWatcher;

const SINGLE_INSTANCE_ID: &str = "io.github.meeloshi.kapok";

/// Shared state managed by Tauri across all IPC commands.
struct AppState {
    player: Arc<MpvPlayer>,
    watcher: LibraryWatcher,
    cache_dir: PathBuf,
    data_dir: PathBuf,
    persist_lock: Arc<Mutex<()>>,
    pending_open_paths: Mutex<Vec<String>>,
    last_window_geom: Mutex<Option<WindowGeometry>>,
    close_to_tray: AtomicBool,
    is_quitting: AtomicBool,
    instance_guard: Mutex<Option<SingleInstanceGuard>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenPathsPayload {
    paths: Vec<String>,
}

fn show_and_focus_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn capture_window_geometry(win: &WebviewWindow, prev: Option<&WindowGeometry>) -> Option<WindowGeometry> {
    let minimized = win.is_minimized().unwrap_or(false);
    if minimized {
        return prev.cloned();
    }
    let maximized = win.is_maximized().unwrap_or(false);
    if maximized {
        // Keep last normal bounds while remembering maximized = true
        return Some(match prev {
            Some(p) => WindowGeometry {
                maximized: true,
                ..p.clone()
            },
            None => WindowGeometry {
                width: 1160,
                height: 740,
                x: None,
                y: None,
                maximized: true,
            },
        });
    }
    let size = win.inner_size().ok()?;
    let pos = win.outer_position().ok();
    if size.width < 760 || size.height < 500 {
        return prev.cloned();
    }
    Some(WindowGeometry {
        width: size.width,
        height: size.height,
        x: pos.map(|p| p.x),
        y: pos.map(|p| p.y),
        maximized: false,
    })
}

fn rect_visible_on_monitors(
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    monitors: &[(i32, i32, u32, u32)],
) -> bool {
    let cx = x + (w as i32) / 2;
    let cy = y + (h as i32) / 2;
    let titlebar_y = y + 20;
    monitors.iter().any(|&(mx, my, mw, mh)| {
        let max_x = mx + mw as i32;
        let max_y = my + mh as i32;
        // Require both the window center and frameless top drag bar to stay reachable on-screen.
        cx >= mx
            && cx <= max_x
            && cy >= my
            && cy <= max_y
            && titlebar_y >= my
            && titlebar_y <= max_y
            && y >= my - 16
    })
}

fn position_visible_on_any_monitor(win: &WebviewWindow, x: i32, y: i32, w: u32, h: u32) -> bool {
    let Ok(monitors) = win.available_monitors() else {
        return false;
    };
    let bounds: Vec<(i32, i32, u32, u32)> = monitors
        .into_iter()
        .map(|m| {
            let pos = m.position();
            let sz = m.size();
            (pos.x, pos.y, sz.width, sz.height)
        })
        .collect();
    rect_visible_on_monitors(x, y, w, h, &bounds)
}

fn restore_window_geometry(win: &WebviewWindow, data_dir: &Path) -> Option<WindowGeometry> {
    let geom = load_window_geometry(data_dir)?;
    let _ = win.set_size(PhysicalSize::new(geom.width, geom.height));
    if let (Some(x), Some(y)) = (geom.x, geom.y) {
        if position_visible_on_any_monitor(win, x, y, geom.width, geom.height) {
            let _ = win.set_position(PhysicalPosition::new(x, y));
        }
    }
    if geom.maximized {
        let _ = win.maximize();
    }
    Some(geom)
}

#[tauri::command]
fn player_status(state: State<'_, AppState>) -> PlayerStatus {
    state.player.status()
}

/// Offloads a blocking [`MpvPlayer`] operation onto the async runtime's blocking pool.
async fn run_player_op<F>(
    state: &State<'_, AppState>,
    op_name: &'static str,
    op: F,
) -> Result<(), String>
where
    F: FnOnce(&MpvPlayer) -> Result<(), String> + Send + 'static,
{
    let player = Arc::clone(&state.player);
    tauri::async_runtime::spawn_blocking(move || op(&player))
        .await
        .map_err(|e| format!("{op_name} join error: {e}"))?
}

#[tauri::command]
async fn player_load(
    state: State<'_, AppState>,
    path: String,
    start_sec: Option<f64>,
    paused: Option<bool>,
) -> Result<(), String> {
    let start = start_sec.unwrap_or(0.0);
    let pause = paused.unwrap_or(false);
    run_player_op(&state, "player_load", move |p| p.load_at(&path, start, pause)).await
}

#[tauri::command]
async fn player_set_paused(state: State<'_, AppState>, paused: bool) -> Result<(), String> {
    run_player_op(&state, "player_set_paused", move |p| p.set_paused(paused)).await
}

#[tauri::command]
async fn player_seek(state: State<'_, AppState>, position_sec: f64) -> Result<(), String> {
    run_player_op(&state, "player_seek", move |p| p.seek(position_sec)).await
}

#[tauri::command]
async fn player_set_volume(
    state: State<'_, AppState>,
    volume_db: f64,
    muted: bool,
) -> Result<(), String> {
    run_player_op(&state, "player_set_volume", move |p| p.set_volume(volume_db, muted)).await
}

#[tauri::command]
async fn scan_paths(state: State<'_, AppState>, paths: Vec<String>) -> Result<ScanResult, String> {
    let cache_dir = state.cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || scan_paths_impl(&paths, &cache_dir))
        .await
        .map_err(|e| format!("scan_paths join error: {e}"))
}

#[tauri::command]
async fn read_track_tags(path: String) -> Result<TrackTagsDetail, String> {
    tauri::async_runtime::spawn_blocking(move || read_track_tags_impl(&path))
        .await
        .map_err(|e| format!("read_track_tags join error: {e}"))?
}

#[tauri::command]
async fn save_track_tags(
    state: State<'_, AppState>,
    path: String,
    update: TrackTagUpdate,
) -> Result<TrackDto, String> {
    let cache_dir = state.cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || save_track_tags_impl(&path, update, &cache_dir))
        .await
        .map_err(|e| format!("save_track_tags join error: {e}"))?
}

#[tauri::command]
async fn move_track_to_folder(source_path: String, target_dir: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || move_track_to_folder_impl(&source_path, &target_dir))
        .await
        .map_err(|e| format!("move_track_to_folder join error: {e}"))?
}

#[tauri::command]
async fn get_waveform_peaks(state: State<'_, AppState>, path: String) -> Result<Option<Vec<f32>>, String> {
    let cache_dir = state.cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || waveform::extract_peaks(&path, &cache_dir))
        .await
        .map_err(|e| format!("waveform join error: {e}"))
}

#[tauri::command]
async fn get_track_lyrics(path: String) -> Result<Vec<LyricLine>, String> {
    tauri::async_runtime::spawn_blocking(move || load_track_lyrics(&path))
        .await
        .map_err(|e| format!("lyrics join error: {e}"))
}

#[tauri::command]
async fn get_lyrics_from_file(path: String) -> Result<Vec<LyricLine>, String> {
    tauri::async_runtime::spawn_blocking(move || load_lyrics_from_file(&path))
        .await
        .map_err(|e| format!("custom lyrics join error: {e}"))
}

#[tauri::command]
fn set_now_playing_title(app: AppHandle, title: Option<String>) {
    let label = title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Kapok");
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_title(label);
    }
    if let Some(tray) = app.tray_by_id("kapok-tray") {
        let _ = tray.set_tooltip(Some(label));
    }
}

#[tauri::command]
async fn load_app_state(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let data_dir = state.data_dir.clone();
    let lock = Arc::clone(&state.persist_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().ok();
        load_state_json(&data_dir)
    })
    .await
    .map_err(|e| format!("load_app_state join error: {e}"))
}

#[tauri::command]
async fn save_app_state(state: State<'_, AppState>, json: String) -> Result<(), String> {
    let data_dir = state.data_dir.clone();
    let lock = Arc::clone(&state.persist_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().ok();
        save_state_json(&data_dir, &json)
    })
    .await
    .map_err(|e| format!("save_app_state join error: {e}"))?
}

#[tauri::command]
async fn load_resume_state(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let data_dir = state.data_dir.clone();
    let lock = Arc::clone(&state.persist_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().ok();
        load_resume_json(&data_dir)
    })
    .await
    .map_err(|e| format!("load_resume_state join error: {e}"))
}

#[tauri::command]
async fn save_resume_state(state: State<'_, AppState>, json: String) -> Result<(), String> {
    let data_dir = state.data_dir.clone();
    let lock = Arc::clone(&state.persist_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().ok();
        save_resume_json(&data_dir, &json)
    })
    .await
    .map_err(|e| format!("save_resume_state join error: {e}"))?
}

#[tauri::command]
fn take_pending_open_paths(state: State<'_, AppState>) -> Vec<String> {
    let Ok(mut guard) = state.pending_open_paths.lock() else {
        return Vec::new();
    };
    std::mem::take(&mut *guard)
}

#[tauri::command]
fn set_close_to_tray(state: State<'_, AppState>, enabled: bool) {
    state.close_to_tray.store(enabled, Ordering::SeqCst);
}

#[tauri::command]
fn watch_library_folders(state: State<'_, AppState>, paths: Vec<String>) {
    state.watcher.set_paths(paths);
}

#[tauri::command]
fn set_tray_lang(app: AppHandle, lang: String) {
    if let Some(tray) = app.tray_by_id("kapok-tray") {
        if let Ok(menu) = build_tray_menu(&app, &lang) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

#[tauri::command]
fn quit_app(app: AppHandle, state: State<'_, AppState>) {
    state.is_quitting.store(true, Ordering::SeqCst);
    if let Some(geom) = state.last_window_geom.lock().ok().and_then(|g| g.clone()) {
        let _ = save_window_geometry(&state.data_dir, &geom);
    }
    app.exit(0);
}

/// Reveals `path` in the OS file manager (`explorer.exe /select` on Windows, `xdg-open` on Linux)
/// off the UI thread so slow/offline drives never stall the WebView.
#[tauri::command]
async fn reveal_in_file_manager(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let target = Path::new(&path);
        if !target.exists() {
            return Err("Target file does not exist".into());
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let stripped = path.strip_prefix(r"\\?\").unwrap_or(&path);
            let clean: String = stripped
                .replace('/', "\\")
                .chars()
                .filter(|c| *c != '"' && !c.is_control())
                .collect();
            std::process::Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{clean}\""))
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {e}"))?;
            return Ok(());
        }

        #[cfg(target_os = "linux")]
        {
            let dir = if target.is_dir() {
                target
            } else {
                target.parent().unwrap_or(target)
            };
            let mut child = std::process::Command::new("xdg-open")
                .arg(dir)
                .spawn()
                .map_err(|e| format!("Failed to open file manager: {e}"))?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(());
        }

        #[allow(unreachable_code)]
        Err("Unsupported platform".into())
    })
    .await
    .map_err(|e| format!("reveal_in_file_manager join error: {e}"))?
}

/// Copies a user-selected background image into the app cache directory using a
/// `(path, size, mtime)` content key, reusing an existing downscaled `_1920.jpg` when present.
#[tauri::command]
async fn prepare_background_image(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let cache_dir = state.cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let src = Path::new(&path);
        if !src.is_file() {
            return Err("Background image file not found".into());
        }
        let meta = std::fs::metadata(src).map_err(|e| e.to_string())?;
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .filter(|s| matches!(s.as_str(), "jpg" | "jpeg" | "png" | "webp"))
            .unwrap_or_else(|| "jpg".to_string());

        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut hasher = Sha256::new();
        hasher.update(format!("{}|{}|{}", src.to_string_lossy(), meta.len(), mtime).as_bytes());
        let key = format!("{:x}", hasher.finalize())[..20].to_string();
        let bg_dir = cache_dir.join("backgrounds");
        std::fs::create_dir_all(&bg_dir).map_err(|e| e.to_string())?;

        let out_jpg = bg_dir.join(format!("{key}_1920.jpg"));
        if out_jpg.is_file() {
            return Ok(out_jpg.to_string_lossy().into_owned());
        }
        let out_orig = bg_dir.join(format!("{key}.{ext}"));
        if !out_orig.is_file() {
            std::fs::copy(src, &out_orig).map_err(|e| format!("Failed to cache image: {e}"))?;
        }
        Ok(out_orig.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("background join error: {e}"))?
}

/// Validates that the background filename stem is a safe ASCII cache key (no path traversal).
fn sanitize_bg_key(source_path: &Path) -> Result<String, String> {
    let stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Invalid background source filename".to_string())?;
    let base_key = stem.strip_suffix("_1920").unwrap_or(stem);
    if base_key.is_empty()
        || base_key.len() > 64
        || !base_key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid background cache key".to_string());
    }
    Ok(base_key.to_string())
}

/// Canonicalizes `target` and deletes it only if it resolves strictly inside `allowed_dir`
/// and is distinct from `keep`.
fn safe_remove_inside_dir(target: &Path, allowed_dir: &Path, keep: &Path) {
    let Ok(canon_dir) = std::fs::canonicalize(allowed_dir) else {
        return;
    };
    let Ok(canon_target) = std::fs::canonicalize(target) else {
        return;
    };
    let Ok(canon_keep) = std::fs::canonicalize(keep) else {
        return;
    };
    if canon_target != canon_keep && canon_target.starts_with(&canon_dir) && canon_target.is_file() {
        let _ = std::fs::remove_file(&canon_target);
    }
}

/// Saves a frontend-downscaled 1920px JPEG background into the cache directory and safely removes
/// the temporary unresized copy inside `cache_dir/backgrounds`.
#[tauri::command]
async fn save_background_data(
    state: State<'_, AppState>,
    source_path: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let cache_dir = state.cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let src = Path::new(&source_path);
        let base_key = sanitize_bg_key(src)?;
        let bg_dir = cache_dir.join("backgrounds");
        std::fs::create_dir_all(&bg_dir).map_err(|e| e.to_string())?;
        let out_jpg = bg_dir.join(format!("{base_key}_1920.jpg"));
        std::fs::write(&out_jpg, bytes).map_err(|e| format!("Failed to write resized bg: {e}"))?;
        safe_remove_inside_dir(src, &bg_dir, &out_jpg);
        Ok(out_jpg.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("save_background join error: {e}"))?
}

fn build_tray_menu(app: &AppHandle, lang: &str) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let zh = lang.eq_ignore_ascii_case("zh");
    let show_item = MenuItemBuilder::with_id("tray_show", if zh { "显示 Kapok" } else { "Show Kapok" }).build(app)?;
    let play_item = MenuItemBuilder::with_id("tray_play", if zh { "播放 / 暂停" } else { "Play / Pause" }).build(app)?;
    let prev_item = MenuItemBuilder::with_id("tray_prev", if zh { "上一曲" } else { "Previous" }).build(app)?;
    let next_item = MenuItemBuilder::with_id("tray_next", if zh { "下一曲" } else { "Next" }).build(app)?;
    let quit_item = MenuItemBuilder::with_id("tray_quit", if zh { "退出 Kapok" } else { "Quit Kapok" }).build(app)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;

    MenuBuilder::new(app)
        .items(&[&show_item, &sep1, &play_item, &prev_item, &next_item, &sep2, &quit_item])
        .build()
}

fn request_graceful_quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.is_quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(geom) = state.last_window_geom.lock().ok().and_then(|g| g.clone()) {
        let _ = save_window_geometry(&state.data_dir, &geom);
    }
    let _ = app.emit("app://quit-requested", ());
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(600));
        handle.exit(0);
    });
}

const CUSTOM_CSS_TEMPLATE: &str = r#"/* Kapok Custom CSS
 * Edit this file, save it, then click "Reload CSS" in Settings -> Appearance -> Custom CSS.
 *
 * Tip: Use [data-theme="light"] / [data-theme="dark"] to customize Light and Dark modes
 * separately without breaking Light <-> Dark switching:
 *
 *   [data-theme="light"] {
 *     --bg: #ffffff;
 *     --bg-sidebar: #f7f6f3;
 *     --bg-player: #ffffff;
 *     --accent: #e88a2e;
 *     --accent-text: #d4741a;
 *     --text: #1f1f1e;
 *     --text-secondary: #767470;
 *   }
 *
 *   [data-theme="dark"] {
 *     --bg: #16181c;
 *     --bg-sidebar: #111316;
 *     --bg-player: #101215;
 *     --accent: #f09336;
 *     --accent-text: #f6a452;
 *     --text: #f0f1f4;
 *     --text-secondary: #969aa4;
 *   }
 */
"#;

#[tauri::command]
async fn read_custom_css(state: State<'_, AppState>) -> Result<String, String> {
    let data_dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let path = data_dir.join("custom.css");
        if !path.is_file() {
            return Ok(String::new());
        }
        let meta = std::fs::metadata(&path).map_err(|e| format!("Failed to stat custom.css: {e}"))?;
        if meta.len() > 512 * 1024 {
            return Err("custom.css exceeds 512 KB limit".to_string());
        }
        std::fs::read_to_string(&path).map_err(|e| format!("Failed to read custom.css: {e}"))
    })
    .await
    .map_err(|e| format!("read_custom_css join error: {e}"))?
}

#[tauri::command]
async fn open_custom_css(state: State<'_, AppState>) -> Result<String, String> {
    let data_dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let _ = std::fs::create_dir_all(&data_dir);
        let path = data_dir.join("custom.css");
        if !path.is_file() {
            std::fs::write(&path, CUSTOM_CSS_TEMPLATE)
                .map_err(|e| format!("Failed to create custom.css: {e}"))?;
        }
        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("explorer.exe")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("Failed to open custom.css: {e}"))?;
        }
        #[cfg(target_os = "linux")]
        {
            let mut child = std::process::Command::new("xdg-open")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("Failed to open custom.css: {e}"))?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Ok(path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("open_custom_css join error: {e}"))?
}

#[tauri::command]
async fn cache_collection_cover(
    state: State<'_, AppState>,
    source_path: String,
) -> Result<String, String> {
    let data_dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let src = std::path::Path::new(&source_path);
        let meta = std::fs::metadata(src)
            .map_err(|e| format!("Failed to stat collection cover image: {e}"))?;
        if meta.len() > 25 * 1024 * 1024 {
            return Err("Collection cover image exceeds 25 MB limit".to_string());
        }
        let bytes = std::fs::read(src)
            .map_err(|e| format!("Failed to read collection cover image: {e}"))?;
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .filter(|s| matches!(s.as_str(), "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp"))
            .unwrap_or_else(|| "jpg".to_string());
        let mut hash: u64 = 0xcbf29ce484222325;
        for b in &bytes {
            hash ^= *b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        let dir = data_dir.join("collection-covers");
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create collection-covers dir: {e}"))?;
        let dest = dir.join(format!("col_{hash:016x}.{ext}"));
        if !dest.is_file() {
            storage::write_atomic(&dest, &bytes)
                .map_err(|e| format!("Failed to save collection cover: {e}"))?;
        }
        Ok(dest.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("cache_collection_cover join error: {e}"))?
}

const ICON_LIGHT_RGBA: &[u8] = include_bytes!("../icons/icon-light.rgba");

#[cfg(target_os = "windows")]
fn move_file_to_trash(path: &std::path::Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;

    #[repr(C)]
    struct ShFileOpStructW {
        hwnd: isize,
        w_func: u32,
        p_from: *const u16,
        p_to: *const u16,
        f_flags: u16,
        f_any_operations_aborted: i32,
        h_name_mappings: isize,
        lpsz_progress_title: *const u16,
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHFileOperationW(lp_file_op: *mut ShFileOpStructW) -> i32;
    }

    const FO_DELETE: u32 = 3;
    const FOF_SILENT: u16 = 0x0004;
    const FOF_NOCONFIRMATION: u16 = 0x0010;
    const FOF_ALLOWUNDO: u16 = 0x0040;
    const FOF_NOERRORUI: u16 = 0x0400;

    // SHFileOperationW requires an absolute path with backslashes and rejects `\\?\` prefixes.
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let raw = resolved.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    if stripped.contains('*') || stripped.contains('?') {
        return Err("Refusing to delete path containing wildcard characters".into());
    }
    let normalized = stripped.replace('/', "\\");

    let wide: Vec<u16> = std::ffi::OsStr::new(&normalized)
        .encode_wide()
        .chain([0u16, 0u16])
        .collect();
    let mut op = ShFileOpStructW {
        hwnd: 0,
        w_func: FO_DELETE,
        p_from: wide.as_ptr(),
        p_to: std::ptr::null(),
        f_flags: FOF_SILENT | FOF_NOCONFIRMATION | FOF_ALLOWUNDO | FOF_NOERRORUI,
        f_any_operations_aborted: 0,
        h_name_mappings: 0,
        lpsz_progress_title: std::ptr::null(),
    };
    let rc = unsafe { SHFileOperationW(&mut op) };
    if rc == 0 && op.f_any_operations_aborted == 0 {
        Ok(())
    } else {
        Err(format!("SHFileOperationW failed with code {rc}"))
    }
}

#[cfg(not(target_os = "windows"))]
fn move_file_to_trash(path: &std::path::Path) -> Result<(), String> {
    if let Ok(status) = std::process::Command::new("gio")
        .arg("trash")
        .arg(path)
        .status()
    {
        if status.success() {
            return Ok(());
        }
    }
    if let Ok(status) = std::process::Command::new("trash-put")
        .arg(path)
        .status()
    {
        if status.success() {
            return Ok(());
        }
    }
    Err("System trash utility (gio or trash-put) is unavailable".into())
}

#[tauri::command]
async fn delete_track_file(
    state: State<'_, AppState>,
    path: String,
    stop_playback: bool,
) -> Result<(), String> {
    let player = Arc::clone(&state.player);
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        if stop_playback {
            let _ = player.stop();
        }
        let p = std::path::Path::new(&path);
        if !p.exists() {
            return Ok(());
        }
        if !p.is_file() {
            return Err("Target path is not a file".into());
        }
        let mut last_err = None;
        for attempt in 0..5 {
            match move_file_to_trash(p) {
                Ok(()) => return Ok(()),
                Err(e) => {
                    last_err = Some(e);
                    if attempt < 4 {
                        std::thread::sleep(std::time::Duration::from_millis(60));
                    }
                }
            }
        }
        Err(last_err.unwrap_or_else(|| "Failed to move file to trash".into()))
    })
    .await
    .map_err(|e| format!("delete_track_file join error: {e}"))?
}

#[tauri::command]
fn set_theme_icon(app: AppHandle, theme: String) {
    let icon = if theme == "light" {
        Some(tauri::image::Image::new(ICON_LIGHT_RGBA, 128, 128).to_owned())
    } else {
        app.default_window_icon().cloned()
    };
    if let Some(img) = icon {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.set_icon(img.clone());
        }
        if let Some(tray) = app.tray_by_id("kapok-tray") {
            let _ = tray.set_icon(Some(img));
        }
    }
}

fn setup_system_tray(app: &tauri::App, initial_lang: &str) -> tauri::Result<()> {
    let menu = build_tray_menu(app.handle(), initial_lang)?;

    let mut builder = TrayIconBuilder::with_id("kapok-tray")
        .tooltip("Kapok")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_show" => show_and_focus_main(app),
            "tray_play" => {
                let _ = app.emit("tray://toggle-play", ());
            }
            "tray_prev" => {
                let _ = app.emit("tray://prev", ());
            }
            "tray_next" => {
                let _ = app.emit("tray://next", ());
            }
            "tray_quit" => request_graceful_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_and_focus_main(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let _ = builder.build(app)?;
    Ok(())
}

/// Configures Tauri plugins, initializes the audio backend, system tray, and runs the event loop.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_args: Vec<String> = std::env::args().skip(1).collect();
    let cwd = std::env::current_dir().ok();
    let initial_paths = collect_cli_media_paths(&initial_args, cwd.as_deref());

    let Some(instance_lock) =
        single_instance::acquire_or_forward(SINGLE_INSTANCE_ID, &initial_paths)
    else {
        return;
    };
    let mut instance_lock = Some(instance_lock);
    let mut initial_paths = Some(initial_paths);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("kapok-cache"));
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| cache_dir.clone());
            let _ = std::fs::create_dir_all(&cache_dir);
            let _ = std::fs::create_dir_all(&data_dir);

            let initial_tray_lang = peek_saved_lang(&data_dir).unwrap_or_else(|| "zh".to_string());
            let restored_geom = app
                .get_webview_window("main")
                .and_then(|win| restore_window_geometry(&win, &data_dir));

            let player = Arc::new(MpvPlayer::init(app.handle().clone()));
            let watch_app = app.handle().clone();
            let watcher = LibraryWatcher::new(move || {
                let _ = watch_app.emit("library://changed", ());
            });
            app.manage(AppState {
                player,
                watcher,
                cache_dir,
                data_dir,
                persist_lock: Arc::new(Mutex::new(())),
                pending_open_paths: Mutex::new(initial_paths.take().unwrap_or_default()),
                last_window_geom: Mutex::new(restored_geom),
                close_to_tray: AtomicBool::new(true),
                is_quitting: AtomicBool::new(false),
                instance_guard: Mutex::new(None),
            });

            if let Some(lock) = instance_lock.take() {
                let app_handle = app.handle().clone();
                let guard = lock.start_listener(move |paths| {
                    show_and_focus_main(&app_handle);
                    if !paths.is_empty() {
                        if let Ok(mut pending) = app_handle.state::<AppState>().pending_open_paths.lock() {
                            pending.extend(paths.iter().cloned());
                        }
                        let _ = app_handle.emit("app://open-paths", OpenPathsPayload { paths });
                    }
                });
                if let Ok(mut slot) = app.state::<AppState>().instance_guard.lock() {
                    *slot = Some(guard);
                }
            }

            if let Err(err) = setup_system_tray(app, &initial_tray_lang) {
                eprintln!("[kapok] tray setup skipped: {err}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            let app = window.app_handle();
            let state = app.state::<AppState>();
            match event {
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                    if let Some(wv) = app.get_webview_window("main") {
                        if let Ok(mut guard) = state.last_window_geom.lock() {
                            if let Some(next) = capture_window_geometry(&wv, guard.as_ref()) {
                                *guard = Some(next);
                            }
                        }
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    if let Some(wv) = app.get_webview_window("main") {
                        if let Ok(mut guard) = state.last_window_geom.lock() {
                            if let Some(next) = capture_window_geometry(&wv, guard.as_ref()) {
                                *guard = Some(next.clone());
                                let _ = save_window_geometry(&state.data_dir, &next);
                            } else if let Some(existing) = guard.as_ref() {
                                let _ = save_window_geometry(&state.data_dir, existing);
                            }
                        }
                    }
                    if state.close_to_tray.load(Ordering::SeqCst)
                        && !state.is_quitting.load(Ordering::SeqCst)
                    {
                        let _ = app.emit("app://flush-state", ());
                        api.prevent_close();
                        let _ = window.hide();
                    } else if !state.is_quitting.load(Ordering::SeqCst) {
                        api.prevent_close();
                        request_graceful_quit(app);
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            player_status,
            player_load,
            player_set_paused,
            player_seek,
            player_set_volume,
            scan_paths,
            read_track_tags,
            save_track_tags,
            move_track_to_folder,
            get_waveform_peaks,
            get_track_lyrics,
            get_lyrics_from_file,
            set_now_playing_title,
            load_app_state,
            save_app_state,
            load_resume_state,
            save_resume_state,
            take_pending_open_paths,
            set_close_to_tray,
            watch_library_folders,
            set_tray_lang,
            quit_app,
            reveal_in_file_manager,
            prepare_background_image,
            save_background_data,
            read_custom_css,
            open_custom_css,
            cache_collection_cover,
            delete_track_file,
            set_theme_icon,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kapok");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_bg_key_accepts_valid_hash_and_rejects_traversal() {
        assert_eq!(
            sanitize_bg_key(Path::new("/tmp/backgrounds/abcdef0123456789abcd.png")).unwrap(),
            "abcdef0123456789abcd"
        );
        assert_eq!(
            sanitize_bg_key(Path::new("abcdef0123456789abcd_1920.jpg")).unwrap(),
            "abcdef0123456789abcd"
        );
        assert!(sanitize_bg_key(Path::new("..")).is_err());
        assert!(sanitize_bg_key(Path::new("foo bar.png")).is_err());
        assert!(sanitize_bg_key(Path::new("a.b.png")).is_err());
    }

    #[test]
    fn safe_remove_blocks_parent_traversal() {
        let root = std::env::temp_dir().join(format!("kapok_bg_test_{}", std::process::id()));
        let bg_dir = root.join("backgrounds");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&bg_dir).unwrap();

        let victim = root.join("victim.txt");
        let kept = bg_dir.join("abc_1920.jpg");
        let inside = bg_dir.join("abc.png");
        std::fs::write(&victim, b"do not delete").unwrap();
        std::fs::write(&kept, b"jpg").unwrap();
        std::fs::write(&inside, b"png").unwrap();

        let traversal = bg_dir.join("..").join("victim.txt");
        safe_remove_inside_dir(&traversal, &bg_dir, &kept);
        assert!(victim.exists(), "file outside bg_dir must not be deleted");

        safe_remove_inside_dir(&inside, &bg_dir, &kept);
        assert!(!inside.exists(), "stale file inside bg_dir should be deleted");
        assert!(kept.exists(), "output file must be kept");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rect_visibility_rejects_unreachable_offscreen_titlebar() {
        let monitors = [(0, 0, 1920, 1080)];
        assert!(rect_visible_on_monitors(100, 80, 1160, 740, &monitors));
        // Slight negative top inset (-8) from snapped frameless windows remains reachable
        assert!(rect_visible_on_monitors(100, -8, 1160, 740, &monitors));
        // Center is still inside monitor (cy = 270), but top titlebar is 100px above screen top
        assert!(!rect_visible_on_monitors(100, -100, 1160, 740, &monitors));
        // Completely off-screen monitor layout
        assert!(!rect_visible_on_monitors(2500, 100, 1160, 740, &monitors));
    }
}
