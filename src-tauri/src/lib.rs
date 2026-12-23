mod library;
mod player;
mod waveform;

use library::{load_track_lyrics, scan_paths as scan_paths_impl, LyricLine, ScanResult};
use player::{MpvPlayer, PlayerStatus};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{Manager, State};

struct AppState {
    player: Arc<MpvPlayer>,
    cache_dir: PathBuf,
}

#[tauri::command]
fn player_status(state: State<'_, AppState>) -> PlayerStatus {
    state.player.status()
}

#[tauri::command]
fn player_load(state: State<'_, AppState>, path: String) -> Result<(), String> {
    state.player.load(&path)
}

#[tauri::command]
fn player_set_paused(state: State<'_, AppState>, paused: bool) -> Result<(), String> {
    state.player.set_paused(paused)
}

#[tauri::command]
fn player_seek(state: State<'_, AppState>, position_sec: f64) -> Result<(), String> {
    state.player.seek(position_sec)
}

#[tauri::command]
fn player_set_volume(state: State<'_, AppState>, volume_db: f64, muted: bool) -> Result<(), String> {
    state.player.set_volume(volume_db, muted)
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

        let mut hasher = Sha256::new();
        hasher.update(format!("{}|{}", src.to_string_lossy(), meta.len()).as_bytes());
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

#[tauri::command]
async fn save_background_data(
    state: State<'_, AppState>,
    source_path: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let cache_dir = state.cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let src = Path::new(&source_path);
        let stem = src
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("bg");
        let base_key = stem.strip_suffix("_1920").unwrap_or(stem);
        let bg_dir = cache_dir.join("backgrounds");
        std::fs::create_dir_all(&bg_dir).map_err(|e| e.to_string())?;
        let out_jpg = bg_dir.join(format!("{base_key}_1920.jpg"));
        std::fs::write(&out_jpg, bytes).map_err(|e| format!("Failed to write resized bg: {e}"))?;
        if src != out_jpg && src.starts_with(&bg_dir) {
            let _ = std::fs::remove_file(src);
        }
        Ok(out_jpg.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("save_background join error: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("zeotrope-cache"));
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
            prepare_background_image,
            save_background_data,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Zeotrope");
}
