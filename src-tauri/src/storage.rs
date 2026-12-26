//! Atomic local JSON persistence for Kapok application state, window geometry, and CLI path parsing.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const STATE_FILE: &str = "state.json";
const RESUME_FILE: &str = "resume.json";
const WINDOW_FILE: &str = "window.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowGeometry {
    pub width: u32,
    pub height: u32,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub maximized: bool,
}

/// Atomically writes `bytes` to `target` using a unique sibling `.tmp` file + rename so crashes or
/// concurrent flushes never leave half-written JSON on disk.
pub fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create dir: {e}"))?;
    }
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("data");
    let tmp = target.with_file_name(format!(".{file_name}.{}.{seq}.tmp", std::process::id()));

    fs::write(&tmp, bytes).map_err(|e| format!("Failed to write temp file: {e}"))?;
    let mut last_err = None;
    for attempt in 0..3 {
        match fs::rename(&tmp, target) {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = Some(err);
                if attempt < 2 {
                    std::thread::sleep(std::time::Duration::from_millis(15));
                }
            }
        }
    }
    let _ = fs::remove_file(&tmp);
    Err(format!(
        "Failed to commit atomic write: {}",
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

pub fn load_state_json(data_dir: &Path) -> Option<String> {
    let path = data_dir.join(STATE_FILE);
    fs::read_to_string(path).ok().filter(|s| !s.trim().is_empty())
}

pub fn save_state_json(data_dir: &Path, json: &str) -> Result<(), String> {
    write_atomic(&data_dir.join(STATE_FILE), json.as_bytes())
}

pub fn load_resume_json(data_dir: &Path) -> Option<String> {
    let path = data_dir.join(RESUME_FILE);
    fs::read_to_string(path).ok().filter(|s| !s.trim().is_empty())
}

pub fn save_resume_json(data_dir: &Path, json: &str) -> Result<(), String> {
    write_atomic(&data_dir.join(RESUME_FILE), json.as_bytes())
}

/// Peeks the persisted UI language (`"zh"` or `"en"`) from `state.json` so native chrome such as
/// the system tray initializes in the user's saved language before the frontend hydrates.
pub fn peek_saved_lang(data_dir: &Path) -> Option<String> {
    #[derive(Deserialize)]
    struct LangSettings {
        lang: Option<String>,
    }
    #[derive(Deserialize)]
    struct StateLangPeek {
        settings: Option<LangSettings>,
    }
    let raw = load_state_json(data_dir)?;
    let parsed: StateLangPeek = serde_json::from_str(&raw).ok()?;
    let lang = parsed.settings?.lang?;
    if lang.eq_ignore_ascii_case("zh") || lang.eq_ignore_ascii_case("en") {
        Some(lang.to_ascii_lowercase())
    } else {
        None
    }
}

pub fn load_window_geometry(data_dir: &Path) -> Option<WindowGeometry> {
    let raw = fs::read_to_string(data_dir.join(WINDOW_FILE)).ok()?;
    let geom: WindowGeometry = serde_json::from_str(&raw).ok()?;
    if geom.width < 760 || geom.height < 500 || geom.width > 10_000 || geom.height > 10_000 {
        return None;
    }
    Some(geom)
}

pub fn save_window_geometry(data_dir: &Path, geom: &WindowGeometry) -> Result<(), String> {
    if geom.width < 760 || geom.height < 500 {
        return Ok(());
    }
    let bytes = serde_json::to_vec_pretty(geom).map_err(|e| e.to_string())?;
    write_atomic(&data_dir.join(WINDOW_FILE), &bytes)
}

/// Extracts existing file or directory paths from CLI arguments (skipping flags starting with `-`
/// and resolving relative paths against `cwd` when supplied).
pub fn collect_cli_media_paths(args: &[String], cwd: Option<&Path>) -> Vec<String> {
    let mut out = Vec::new();
    for raw in args {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with('-') {
            continue;
        }
        let candidate = PathBuf::from(trimmed);
        let resolved = if candidate.is_absolute() {
            candidate
        } else if let Some(base) = cwd {
            base.join(candidate)
        } else {
            candidate
        };
        if resolved.exists() {
            let s = resolved.to_string_lossy().into_owned();
            if !out.contains(&s) {
                out.push(s);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_state_and_window_roundtrip() {
        let dir = std::env::temp_dir().join(format!("kapok_storage_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        save_state_json(&dir, r#"{"ok":true}"#).unwrap();
        assert_eq!(load_state_json(&dir).as_deref(), Some(r#"{"ok":true}"#));

        save_state_json(&dir, r#"{"ok":2}"#).unwrap();
        assert_eq!(load_state_json(&dir).as_deref(), Some(r#"{"ok":2}"#));

        save_resume_json(&dir, r#"{"resume":null,"savedAt":123}"#).unwrap();
        assert_eq!(
            load_resume_json(&dir).as_deref(),
            Some(r#"{"resume":null,"savedAt":123}"#)
        );

        save_state_json(&dir, r#"{"settings":{"lang":"en"}}"#).unwrap();
        assert_eq!(peek_saved_lang(&dir).as_deref(), Some("en"));

        let geom = WindowGeometry {
            width: 1280,
            height: 800,
            x: Some(120),
            y: Some(80),
            maximized: false,
        };
        save_window_geometry(&dir, &geom).unwrap();
        assert_eq!(load_window_geometry(&dir), Some(geom));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cli_paths_filters_flags_and_resolves_relative() {
        let dir = std::env::temp_dir().join(format!("kapok_cli_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let sample = dir.join("track.flac");
        fs::write(&sample, b"fake").unwrap();

        let args = vec![
            "--minimized".to_string(),
            "missing.mp3".to_string(),
            "track.flac".to_string(),
            sample.to_string_lossy().into_owned(),
        ];
        let found = collect_cli_media_paths(&args, Some(&dir));
        assert_eq!(found.len(), 1);
        assert!(found[0].ends_with("track.flac"));

        let _ = fs::remove_dir_all(&dir);
    }
}
