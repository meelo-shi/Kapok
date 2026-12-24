use lofty::config::ParseOptions;
use lofty::file::{AudioFile, FileType, TaggedFileExt};
use lofty::picture::MimeType;
use lofty::prelude::{Accessor, ItemKey};
use lofty::probe::Probe;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

const AUDIO_EXTS: &[&str] = &[
    "flac", "mp3", "m4a", "aac", "alac", "opus", "ogg", "oga", "wav", "aiff", "aif", "ape", "wv",
    "dsf", "dff", "mpc", "shn", "wma",
];

const FOLDER_COVER_CANDIDATES: &[&str] = &[
    "cover.jpg",
    "cover.jpeg",
    "cover.png",
    "cover.webp",
    "folder.jpg",
    "folder.jpeg",
    "folder.png",
    "front.jpg",
    "front.png",
];

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackDto {
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_sec: f64,
    pub codec: Option<String>,
    pub bits: Option<u32>,
    pub sample_rate: Option<u32>,
    pub bitrate: Option<u32>,
    pub channels: Option<u32>,
    pub encoding_profile: Option<String>,
    pub is_lossless: Option<bool>,
    pub file_size_bytes: Option<u64>,
    pub year: Option<u32>,
    pub genre: Option<String>,
    pub cover_path: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderTreeDto {
    pub name: String,
    pub path: String,
    pub track_ids: Vec<String>,
    pub subfolders: Vec<FolderTreeDto>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub tracks: Vec<TrackDto>,
    pub folder_name: Option<String>,
    pub folder_trees: Vec<FolderTreeDto>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time_sec: Option<f64>,
    pub text: String,
}

fn stable_hash(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    format!("{:x}", digest)[..16].to_string()
}

fn is_audio_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| AUDIO_EXTS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn file_type_info(ft: FileType, ext: &str) -> (&'static str, Option<bool>) {
    match ft {
        FileType::Flac => ("FLAC", Some(true)),
        FileType::Mpeg => ("MP3", Some(false)),
        FileType::Mp4 => match ext {
            "alac" => ("ALAC", Some(true)),
            _ => ("AAC", Some(false)),
        },
        FileType::Aac => ("AAC", Some(false)),
        FileType::Opus => ("OPUS", Some(false)),
        FileType::Vorbis => ("OGG", Some(false)),
        FileType::Wav => ("WAV", Some(true)),
        FileType::Aiff => ("AIFF", Some(true)),
        FileType::Ape => ("APE", Some(true)),
        FileType::WavPack => ("WV", Some(true)),
        FileType::Mpc => ("MPC", Some(false)),
        _ => match ext {
            "dsf" | "dff" => ("DSD", Some(true)),
            "shn" => ("SHN", Some(true)),
            "wma" => ("WMA", Some(false)),
            "flac" => ("FLAC", Some(true)),
            "mp3" => ("MP3", Some(false)),
            "opus" => ("OPUS", Some(false)),
            "ogg" => ("OGG", Some(false)),
            "wav" => ("WAV", Some(true)),
            "ape" => ("APE", Some(true)),
            "mpc" => ("MPC", Some(false)),
            "alac" => ("ALAC", Some(true)),
            "aac" | "m4a" => ("AAC", Some(false)),
            _ => ("AUDIO", None),
        },
    }
}

fn find_folder_cover(audio_path: &Path) -> Option<String> {
    let parent = audio_path.parent()?;
    for cand in FOLDER_COVER_CANDIDATES {
        let p = parent.join(cand);
        if p.is_file() {
            return Some(p.to_string_lossy().into_owned());
        }
    }
    None
}

fn save_embedded_cover(cache_dir: &Path, data: &[u8], mime: Option<&MimeType>) -> Option<String> {
    let ext = match mime {
        Some(MimeType::Png) => "png",
        Some(MimeType::Gif) => "gif",
        Some(MimeType::Bmp) => "bmp",
        Some(MimeType::Tiff) => "tiff",
        _ => "jpg",
    };
    let mut hasher = Sha256::new();
    hasher.update(data);
    let key = format!("{:x}", hasher.finalize())[..20].to_string();
    let cover_dir = cache_dir.join("covers");
    let _ = fs::create_dir_all(&cover_dir);
    let out = cover_dir.join(format!("{key}.{ext}"));
    if !out.exists() {
        fs::write(&out, data).ok()?;
    }
    Some(out.to_string_lossy().into_owned())
}

fn read_track_meta(path: &Path, cache_dir: &Path) -> TrackDto {
    let path_str = path.to_string_lossy().into_owned();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let file_size_bytes = fs::metadata(path).ok().map(|m| m.len());
    let fallback_title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown")
        .to_string();

    let mut title = fallback_title;
    let mut artist = String::new();
    let mut album = String::new();
    let mut duration_sec = 0.0;
    let codec: Option<String>;
    let mut bits: Option<u32> = None;
    let mut sample_rate: Option<u32> = None;
    let mut bitrate: Option<u32> = None;
    let mut channels: Option<u32> = None;
    let is_lossless: Option<bool>;
    let mut year: Option<u32> = None;
    let mut genre: Option<String> = None;
    let mut cover_path: Option<String> = None;

    let probe_res = Probe::open(path)
        .ok()
        .and_then(|p| p.options(ParseOptions::new().read_properties(true)).read().ok());

    if let Some(tagged) = probe_res {
        let (codec_label, lossless) = file_type_info(tagged.file_type(), &ext);
        codec = Some(codec_label.to_string());
        is_lossless = lossless;

        let props = tagged.properties();
        duration_sec = props.duration().as_secs_f64();
        bits = props.bit_depth().map(|b| b as u32);
        sample_rate = props.sample_rate();
        bitrate = props.audio_bitrate().or_else(|| props.overall_bitrate());
        channels = props.channels().map(|c| c as u32);

        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(v) = tag.title() {
                if !v.trim().is_empty() {
                    title = v.trim().to_string();
                }
            }
            if let Some(v) = tag.artist() {
                artist = v.trim().to_string();
            }
            if let Some(v) = tag.album() {
                album = v.trim().to_string();
            }
            year = tag.year();
            if let Some(v) = tag.genre() {
                if !v.trim().is_empty() {
                    genre = Some(v.trim().to_string());
                }
            }
            if let Some(pic) = tag.pictures().first() {
                cover_path = save_embedded_cover(cache_dir, pic.data(), pic.mime_type());
            }
        }
    } else {
        let (codec_label, lossless) = file_type_info(FileType::Custom("unknown"), &ext);
        codec = Some(codec_label.to_string());
        is_lossless = lossless;
    }

    if cover_path.is_none() {
        cover_path = find_folder_cover(path);
    }

    TrackDto {
        id: format!("trk_{}", stable_hash(&path_str)),
        path: path_str,
        title,
        artist,
        album,
        duration_sec,
        codec,
        bits,
        sample_rate,
        bitrate,
        channels,
        encoding_profile: None,
        is_lossless,
        file_size_bytes,
        year,
        genre,
        cover_path,
    }
}

fn scan_folder_recursive(
    dir: &Path,
    cache_dir: &Path,
    tracks_by_path: &mut BTreeMap<String, TrackDto>,
    ordered_ids: &mut Vec<String>,
) -> Option<FolderTreeDto> {
    let entries = fs::read_dir(dir).ok()?;
    let mut files = Vec::new();
    let mut dirs = Vec::new();

    for entry in entries.filter_map(|e| e.ok()) {
        let ep = entry.path();
        if ep.is_dir() {
            dirs.push(ep);
        } else if ep.is_file() && is_audio_file(&ep) {
            files.push(ep);
        }
    }

    files.sort_by(|a, b| {
        a.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase()
            .cmp(&b.file_name().unwrap_or_default().to_string_lossy().to_lowercase())
    });
    dirs.sort_by(|a, b| {
        a.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase()
            .cmp(&b.file_name().unwrap_or_default().to_string_lossy().to_lowercase())
    });

    let mut track_ids = Vec::new();
    for fp in files {
        let key = fp.to_string_lossy().into_owned();
        let id = if let Some(existing) = tracks_by_path.get(&key) {
            existing.id.clone()
        } else {
            let meta = read_track_meta(&fp, cache_dir);
            let tid = meta.id.clone();
            ordered_ids.push(key.clone());
            tracks_by_path.insert(key, meta);
            tid
        };
        track_ids.push(id);
    }

    let mut subfolders = Vec::new();
    for dp in dirs {
        if let Some(sub) = scan_folder_recursive(&dp, cache_dir, tracks_by_path, ordered_ids) {
            subfolders.push(sub);
        }
    }

    if track_ids.is_empty() && subfolders.is_empty() {
        return None;
    }

    let name = dir
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| dir.to_string_lossy().into_owned());

    Some(FolderTreeDto {
        name,
        path: dir.to_string_lossy().into_owned(),
        track_ids,
        subfolders,
    })
}

pub fn scan_paths(paths: &[String], cache_dir: &Path) -> ScanResult {
    let mut tracks_by_path: BTreeMap<String, TrackDto> = BTreeMap::new();
    let mut ordered_keys: Vec<String> = Vec::new();
    let mut folder_trees: Vec<FolderTreeDto> = Vec::new();
    let mut folder_name: Option<String> = None;

    for raw in paths {
        let p = Path::new(raw);
        if p.is_dir() {
            if let Some(tree) = scan_folder_recursive(p, cache_dir, &mut tracks_by_path, &mut ordered_keys) {
                if folder_name.is_none() {
                    folder_name = Some(tree.name.clone());
                }
                folder_trees.push(tree);
            }
        } else if p.is_file() && is_audio_file(p) {
            let key = p.to_string_lossy().into_owned();
            if !tracks_by_path.contains_key(&key) {
                let meta = read_track_meta(p, cache_dir);
                ordered_keys.push(key.clone());
                tracks_by_path.insert(key, meta);
            }
        }
    }

    let tracks = ordered_keys
        .into_iter()
        .filter_map(|k| tracks_by_path.remove(&k))
        .collect();

    ScanResult {
        tracks,
        folder_name,
        folder_trees,
    }
}

fn parse_lrc_timestamp(token: &str) -> Option<f64> {
    let (mins, rest) = token.split_once(':')?;
    let m: f64 = mins.trim().parse().ok()?;
    let s: f64 = rest.trim().parse().ok()?;
    if m.is_finite() && s.is_finite() && m >= 0.0 && s >= 0.0 {
        Some(m * 60.0 + s)
    } else {
        None
    }
}

fn parse_lyrics_text(raw: &str) -> Vec<LyricLine> {
    let text = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let mut timed: Vec<LyricLine> = Vec::new();
    let mut plain: Vec<LyricLine> = Vec::new();

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut cursor = trimmed;
        let mut stamps: Vec<f64> = Vec::new();
        while cursor.starts_with('[') {
            if let Some(end) = cursor.find(']') {
                let inside = &cursor[1..end];
                if let Some(ts) = parse_lrc_timestamp(inside) {
                    stamps.push(ts);
                    cursor = cursor[end + 1..].trim_start();
                    continue;
                } else {
                    // Metadata tag like [ar:...], [ti:...], [offset:...]
                    if inside.contains(':') {
                        cursor = "";
                        stamps.clear();
                    }
                    break;
                }
            } else {
                break;
            }
        }
        if !stamps.is_empty() {
            let body = cursor.trim().to_string();
            for ts in stamps {
                timed.push(LyricLine {
                    time_sec: Some(ts),
                    text: body.clone(),
                });
            }
        } else if !cursor.is_empty() {
            plain.push(LyricLine {
                time_sec: None,
                text: cursor.to_string(),
            });
        }
    }

    if !timed.is_empty() {
        timed.sort_by(|a, b| a.time_sec.unwrap_or(0.0).total_cmp(&b.time_sec.unwrap_or(0.0)));
        timed
    } else {
        plain
    }
}

pub fn load_track_lyrics(path_str: &str) -> Vec<LyricLine> {
    let path = Path::new(path_str);
    // 1. Same-directory .lrc
    let lrc_path = path.with_extension("lrc");
    if lrc_path.is_file() {
        if let Ok(raw) = fs::read_to_string(&lrc_path) {
            let parsed = parse_lyrics_text(&raw);
            if !parsed.is_empty() {
                return parsed;
            }
        }
    }

    // 2. Embedded lyrics via lofty
    if let Ok(probe) = Probe::open(path) {
        if let Ok(tagged) = probe.options(ParseOptions::new().read_properties(false)).read() {
            if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                if let Some(raw) = tag.get_string(&ItemKey::Lyrics) {
                    let parsed = parse_lyrics_text(raw);
                    if !parsed.is_empty() {
                        return parsed;
                    }
                }
            }
        }
    }

    // 3. Same-directory .txt fallback
    let txt_path = path.with_extension("txt");
    if txt_path.is_file() {
        if let Ok(raw) = fs::read_to_string(&txt_path) {
            let parsed = parse_lyrics_text(&raw);
            if !parsed.is_empty() {
                return parsed;
            }
        }
    }

    Vec::new()
}
