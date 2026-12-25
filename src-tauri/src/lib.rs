//! Tauri application bootstrap and IPC command layer for Kapok.
//!
//! Owns shared `AppState` (`libmpv` player handle + app cache directory) and dispatches all
//! blocking I/O and audio FFI commands onto Tokio's blocking thread pool so the WebView UI thread
//! never stalls.

mod library;
mod player;
mod waveform;

use library::{load_track_lyrics, scan_paths as scan_paths_impl, LyricLine, ScanResult};
use player::{MpvPlayer, PlayerStatus};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;
use tauri::{Manager, State};

/// Shared state managed by Tauri across all IPC commands.
struct AppState {
    player: Arc<MpvPlayer>,
    cache_dir: PathBuf,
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
async fn player_load(state: State<'_, AppState>, path: String) -> Result<(), String> {
    run_player_op(&state, "player_load", move |p| p.load(&path)).await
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
fn reveal_in_file_manager(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.exists() {
        return Err("Target file does not exist".into());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // Pass exact raw_arg so Windows Explorer handles spaces and commas cleanly.
        let clean = path.replace('/', "\\").replace('"', "");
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
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("Failed to open file manager: {e}"))?;
        return Ok(());
    }

    #[allow(unreachable_code)]
    Err("Unsupported platform".into())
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

        // Reuse already-downscaled JPEG cache if present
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

/// Configures Tauri plugins, initializes the audio backend, and runs the desktop event loop.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("kapok-cache"));
            let _ = std::fs::create_dir_all(&cache_dir);
            let player = Arc::new(MpvPlayer::init(app.handle().clone()));
            app.manage(AppState { player, cache_dir });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            player_status,
            player_load,
            player_set_paused,
            player_seek,
            player_set_volume,
            scan_paths,
            get_waveform_peaks,
            get_track_lyrics,
            reveal_in_file_manager,
            prepare_background_image,
            save_background_data,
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
}
