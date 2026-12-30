//! Music library scanner, metadata/cover extractor, and LRC lyrics loader.
//!
//! Recursively indexes directories (skipping symlinks/NTFS junctions to avoid cycles), inspects
//! audio container tags & properties via `lofty` (including accurate MP4 ALAC/AAC codec
//! detection), caches embedded front covers atomically, and parses UTF-8 / UTF-16 / GB18030
//! `.lrc` / `.txt` lyrics with `[offset]` support.

use encoding_rs::{GB18030, UTF_16BE, UTF_16LE};
use lofty::config::{ParseOptions, WriteOptions};
use lofty::file::{AudioFile, FileType, TaggedFileExt};
use lofty::mp4::{Mp4Codec, Mp4File};
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::prelude::{Accessor, ItemKey, TagExt};
use lofty::probe::Probe;
use lofty::tag::Tag;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub(crate) const AUDIO_EXTS: &[&str] = &[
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

/// Serializable audio track metadata returned to the frontend.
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

/// Editable metadata fields for a single track (loaded on demand when opening the editor).
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackTagsDetail {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub composer: String,
    pub year: Option<u32>,
    pub comment: String,
    pub has_lyrics: bool,
    pub has_embedded_cover: bool,
}

/// Editable metadata fields submitted from the frontend tag editor dialog.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackTagUpdate {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub composer: String,
    pub year: Option<u32>,
    pub comment: String,
    /// `None` = keep existing embedded lyrics; `Some("")` = remove embedded lyrics;
    /// `Some(path)` = read `.lrc`/`.txt` file and embed into `ItemKey::Lyrics`.
    pub lyrics_file_path: Option<String>,
    /// `None` = keep existing embedded cover; `Some("")` = remove front cover;
    /// `Some(path)` = embed new front cover image from disk.
    pub cover_image_path: Option<String>,
}

/// Recursive folder node preserving on-disk directory hierarchy for the sidebar tree.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderTreeDto {
    pub name: String,
    pub path: String,
    pub track_ids: Vec<String>,
    pub subfolders: Vec<FolderTreeDto>,
}

/// Aggregated result of scanning one or more file/folder paths.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub tracks: Vec<TrackDto>,
    pub folder_name: Option<String>,
    pub folder_trees: Vec<FolderTreeDto>,
}

/// Single lyric entry; `time_sec` is `None` for unsynced plain-text lyrics.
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
    // Case-insensitive fallback for Linux filesystems (e.g. Cover.jpg, FOLDER.PNG)
    #[cfg(not(windows))]
    if let Ok(entries) = fs::read_dir(parent) {
        let mut best: Option<(usize, std::path::PathBuf)> = None;
        for entry in entries.filter_map(|e| e.ok()) {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if let Some(rank) = FOLDER_COVER_CANDIDATES.iter().position(|&c| c == name) {
                let p = entry.path();
                if p.is_file() && best.as_ref().is_none_or(|(b, _)| rank < *b) {
                    best = Some((rank, p));
                }
            }
        }
        if let Some((_, p)) = best {
            return Some(p.to_string_lossy().into_owned());
        }
    }
    None
}

fn save_embedded_cover(cache_dir: &Path, data: &[u8], mime: Option<&MimeType>) -> Option<String> {
    if data.is_empty() {
        return None;
    }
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
        static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = cover_dir.join(format!("{key}.{}.{seq}.tmp", std::process::id()));
        fs::write(&tmp, data).ok()?;
        if fs::rename(&tmp, &out).is_err() {
            let _ = fs::remove_file(&tmp);
            if !out.is_file() {
                return None;
            }
        }
    }
    Some(out.to_string_lossy().into_owned())
}

fn detect_mp4_codec_info(path: &Path, ext: &str, bit_depth: Option<u32>) -> (&'static str, Option<bool>) {
    let codec = File::open(path)
        .ok()
        .and_then(|mut f| Mp4File::read_from(&mut f, ParseOptions::new().read_tags(false).read_properties(true)).ok())
        .map(|mp4| *mp4.properties().codec());
    match codec {
        Some(Mp4Codec::ALAC) => ("ALAC", Some(true)),
        Some(Mp4Codec::FLAC) => ("FLAC", Some(true)),
        Some(Mp4Codec::MP3) => ("MP3", Some(false)),
        Some(Mp4Codec::AAC) => ("AAC", Some(false)),
        _ if ext == "alac" || bit_depth.is_some() => ("ALAC", Some(true)),
        _ => ("AAC", Some(false)),
    }
}

fn is_lofty_validated_ext(ext: &str) -> bool {
    matches!(
        ext,
        "flac"
            | "mp3"
            | "m4a"
            | "aac"
            | "alac"
            | "opus"
            | "ogg"
            | "oga"
            | "wav"
            | "aiff"
            | "aif"
            | "ape"
            | "wv"
            | "mpc"
    )
}

fn read_track_meta(path: &Path, cache_dir: &Path) -> Option<TrackDto> {
    let file_size_bytes = fs::metadata(path).ok().map(|m| m.len()).unwrap_or(0);
    if file_size_bytes == 0 || File::open(path).is_err() {
        return None;
    }

    let path_str = path.to_string_lossy().into_owned();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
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
        let props = tagged.properties();
        duration_sec = props.duration().as_secs_f64();
        bits = props.bit_depth().map(|b| b as u32);
        sample_rate = props.sample_rate();
        bitrate = props.audio_bitrate().or_else(|| props.overall_bitrate());
        channels = props.channels().map(|c| c as u32);

        if is_lofty_validated_ext(&ext) && duration_sec <= 0.0 && sample_rate.is_none() {
            return None;
        }

        let (codec_label, lossless) = if tagged.file_type() == FileType::Mp4 {
            detect_mp4_codec_info(path, &ext, bits)
        } else {
            file_type_info(tagged.file_type(), &ext)
        };
        codec = Some(codec_label.to_string());
        is_lossless = lossless;

        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(v) = tag.title() {
                if !v.trim().is_empty() {
                    title = v.trim().to_string();
                }
            }
            if let Some(v) = tag.artist() {
                artist = v.trim().to_string();
            }
            if artist.is_empty() {
                for key in [ItemKey::Composer, ItemKey::AlbumArtist] {
                    if let Some(fallback) = tag.get_string(&key) {
                        let trimmed = fallback.trim();
                        if !trimmed.is_empty() {
                            artist = trimmed.to_string();
                            break;
                        }
                    }
                }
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
            let preferred_pic = tag
                .pictures()
                .iter()
                .find(|p| p.pic_type() == PictureType::CoverFront)
                .or_else(|| tag.pictures().first());
            if let Some(pic) = preferred_pic {
                cover_path = save_embedded_cover(cache_dir, pic.data(), pic.mime_type());
            }
        }
    } else {
        // Reject corrupted or unreadable audio files for formats lofty can validate
        if is_lofty_validated_ext(&ext) {
            return None;
        }
        let (codec_label, lossless) = file_type_info(FileType::Custom("unknown"), &ext);
        codec = Some(codec_label.to_string());
        is_lossless = lossless;
    }

    if cover_path.is_none() {
        cover_path = find_folder_cover(path);
    }

    Some(TrackDto {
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
        file_size_bytes: Some(file_size_bytes),
        year,
        genre,
        cover_path,
    })
}

fn sort_by_name_ci(paths: &mut [PathBuf]) {
    paths.sort_by_cached_key(|p| {
        p.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase()
    });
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
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        // Skip symlinks / NTFS junctions to avoid recursive directory cycles
        if ft.is_symlink() {
            continue;
        }
        let ep = entry.path();
        if ft.is_dir() {
            dirs.push(ep);
        } else if ft.is_file() && is_audio_file(&ep) {
            files.push(ep);
        }
    }

    sort_by_name_ci(&mut files);
    sort_by_name_ci(&mut dirs);

    let mut track_ids = Vec::new();
    for fp in files {
        let key = fp.to_string_lossy().into_owned();
        let id = if let Some(existing) = tracks_by_path.get(&key) {
            existing.id.clone()
        } else if let Some(meta) = read_track_meta(&fp, cache_dir) {
            let tid = meta.id.clone();
            ordered_ids.push(key.clone());
            tracks_by_path.insert(key, meta);
            tid
        } else {
            continue;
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

/// Scans a list of audio files and/or directories, returning deduplicated track metadata and
/// nested folder trees in deterministic case-insensitive filename order.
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
            if let std::collections::btree_map::Entry::Vacant(entry) = tracks_by_path.entry(key) {
                if let Some(meta) = read_track_meta(p, cache_dir) {
                    ordered_keys.push(entry.key().clone());
                    entry.insert(meta);
                }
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

/// Reads all editable metadata fields for a single audio file on demand.
pub fn read_track_tags(path_str: &str) -> Result<TrackTagsDetail, String> {
    let path = Path::new(path_str);
    if !path.is_file() {
        return Err("Audio file not found".into());
    }
    let tagged = Probe::open(path)
        .map_err(|e| format!("Failed to open audio file: {e}"))?
        .options(ParseOptions::new().read_properties(false))
        .read()
        .map_err(|e| format!("Failed to read audio tags: {e}"))?;

    let mut detail = TrackTagsDetail::default();
    if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
        detail.title = tag.title().map(|s| s.trim().to_string()).unwrap_or_default();
        detail.artist = tag.artist().map(|s| s.trim().to_string()).unwrap_or_default();
        detail.album = tag.album().map(|s| s.trim().to_string()).unwrap_or_default();
        detail.composer = tag
            .get_string(&ItemKey::Composer)
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        detail.year = tag.year();
        detail.comment = tag.comment().map(|s| s.trim().to_string()).unwrap_or_default();
        detail.has_lyrics = tag
            .get_string(&ItemKey::Lyrics)
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        detail.has_embedded_cover = tag
            .pictures()
            .iter()
            .any(|p| p.pic_type() == PictureType::CoverFront && !p.data().is_empty());
    }
    Ok(detail)
}

/// Writes updated metadata tags (and optional embedded front cover) directly into the audio file
/// via `lofty`, then re-reads and returns the refreshed [`TrackDto`].
pub fn save_track_tags(
    path_str: &str,
    update: TrackTagUpdate,
    cache_dir: &Path,
) -> Result<TrackDto, String> {
    let path = Path::new(path_str);
    if !path.is_file() {
        return Err("Audio file not found".into());
    }

    let mut tagged = Probe::open(path)
        .map_err(|e| format!("Failed to open audio file: {e}"))?
        .options(ParseOptions::new().read_properties(false))
        .read()
        .map_err(|e| format!("Failed to read audio tags: {e}"))?;

    let tag_type = tagged.primary_tag_type();
    if tagged.primary_tag_mut().is_none() && tagged.first_tag_mut().is_none() {
        tagged.insert_tag(Tag::new(tag_type));
    }

    let tag = if let Some(t) = tagged.primary_tag_mut() {
        t
    } else if let Some(t) = tagged.first_tag_mut() {
        t
    } else {
        return Err("Audio format does not support tag editing".into());
    };

    let title = update.title.trim();
    if title.is_empty() {
        tag.remove_title();
    } else {
        tag.set_title(title.to_string());
    }

    let artist = update.artist.trim();
    if artist.is_empty() {
        tag.remove_artist();
    } else {
        tag.set_artist(artist.to_string());
    }

    let album = update.album.trim();
    if album.is_empty() {
        tag.remove_album();
    } else {
        tag.set_album(album.to_string());
    }

    let composer = update.composer.trim();
    if composer.is_empty() {
        tag.remove_key(&ItemKey::Composer);
    } else {
        tag.insert_text(ItemKey::Composer, composer.to_string());
    }

    if let Some(y) = update.year.filter(|&y| y > 0 && y <= 9999) {
        tag.set_year(y);
    } else {
        tag.remove_year();
    }

    let comment = update.comment.trim();
    if comment.is_empty() {
        tag.remove_comment();
    } else {
        tag.set_comment(comment.to_string());
    }

    if let Some(lyrics_path_str) = update.lyrics_file_path {
        let trimmed = lyrics_path_str.trim();
        if trimmed.is_empty() {
            tag.remove_key(&ItemKey::Lyrics);
        } else {
            let text = read_text_file_smart(Path::new(trimmed))
                .ok_or_else(|| "Failed to read lyrics file".to_string())?;
            if text.trim().is_empty() {
                return Err("Selected lyrics file is empty".into());
            }
            tag.insert_text(ItemKey::Lyrics, text);
        }
    }

    if let Some(cover_path_str) = update.cover_image_path {
        let trimmed = cover_path_str.trim();
        if trimmed.is_empty() {
            tag.remove_picture_type(PictureType::CoverFront);
        } else {
            let mut img_file =
                File::open(trimmed).map_err(|e| format!("Failed to open cover image: {e}"))?;
            let mut pic = Picture::from_reader(&mut img_file)
                .map_err(|e| format!("Invalid cover image: {e}"))?;
            pic.set_pic_type(PictureType::CoverFront);
            tag.remove_picture_type(PictureType::CoverFront);
            tag.push_picture(pic);
        }
    }

    tag.save_to_path(path, WriteOptions::default())
        .map_err(|e| format!("Failed to write audio tags: {e}"))?;

    read_track_meta(path, cache_dir)
        .ok_or_else(|| "Failed to re-read audio metadata after saving".to_string())
}

/// Moves an audio file (plus matching `.lrc` / `.txt` sidecars when present) into `target_dir`
/// on disk, falling back to copy + remove across volumes, and returns the new file path.
pub fn move_track_to_folder(source_path: &str, target_dir: &str) -> Result<String, String> {
    let src = Path::new(source_path);
    let dst_dir = Path::new(target_dir);
    if !src.is_file() {
        return Err("Source audio file not found".into());
    }
    if !dst_dir.is_dir() {
        return Err("Target folder does not exist".into());
    }
    let file_name = src
        .file_name()
        .ok_or_else(|| "Invalid source filename".to_string())?;
    let dst = dst_dir.join(file_name);

    if let (Ok(c_src), Ok(c_dst_dir)) = (fs::canonicalize(src), fs::canonicalize(dst_dir)) {
        if c_src.parent() == Some(c_dst_dir.as_path()) {
            return Err("Track is already in this folder".into());
        }
    }
    if dst.exists() {
        return Err("A file with the same name already exists in the target folder".into());
    }

    let move_one = |from: &Path, to: &Path| -> Result<(), String> {
        if fs::rename(from, to).is_ok() {
            return Ok(());
        }
        fs::copy(from, to).map_err(|e| format!("Failed to copy file: {e}"))?;
        if let Err(err) = fs::remove_file(from) {
            let _ = fs::remove_file(to);
            return Err(format!("Failed to remove original file after copy: {err}"));
        }
        Ok(())
    };

    move_one(src, &dst)?;

    // Best-effort move matching sidecar lyrics files alongside the audio file
    for ext in ["lrc", "txt"] {
        let sidecar_src = src.with_extension(ext);
        if sidecar_src.is_file() {
            let sidecar_dst = dst.with_extension(ext);
            if !sidecar_dst.exists() {
                let _ = move_one(&sidecar_src, &sidecar_dst);
            }
        }
    }

    Ok(dst.to_string_lossy().into_owned())
}

fn parse_lrc_timestamp(token: &str) -> Option<f64> {
    let parts: Vec<&str> = token.split(':').map(str::trim).collect();
    match parts.as_slice() {
        [mins, secs] => {
            let m: f64 = mins.parse().ok()?;
            let s: f64 = secs.parse().ok()?;
            if m.is_finite() && s.is_finite() && m >= 0.0 && s >= 0.0 {
                Some(m * 60.0 + s)
            } else {
                None
            }
        }
        [a, b, c] => {
            if c.contains('.') {
                // [hh:mm:ss.xx]
                let h: f64 = a.parse().ok()?;
                let m: f64 = b.parse().ok()?;
                let s: f64 = c.parse().ok()?;
                if h.is_finite() && m.is_finite() && s.is_finite() && h >= 0.0 && m >= 0.0 && s >= 0.0 {
                    Some(h * 3600.0 + m * 60.0 + s)
                } else {
                    None
                }
            } else {
                // Legacy [mm:ss:xx] / [mm:ss:xxx] colon-separated fractional seconds
                let m: f64 = a.parse().ok()?;
                let s: f64 = b.parse().ok()?;
                let frac_digits = c.len();
                if frac_digits == 0 || !c.bytes().all(|ch| ch.is_ascii_digit()) {
                    return None;
                }
                let frac_val: f64 = c.parse().ok()?;
                let frac = frac_val / 10.0_f64.powi(frac_digits as i32);
                if m.is_finite() && s.is_finite() && frac.is_finite() && m >= 0.0 && s >= 0.0 {
                    Some(m * 60.0 + s + frac)
                } else {
                    None
                }
            }
        }
        _ => None,
    }
}

fn decode_text_bytes(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        if let Ok(s) = std::str::from_utf8(rest) {
            return s.to_string();
        }
    } else if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let (cow, _) = UTF_16LE.decode_without_bom_handling(rest);
        return cow.into_owned();
    } else if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let (cow, _) = UTF_16BE.decode_without_bom_handling(rest);
        return cow.into_owned();
    }

    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }

    let (cow, _, _) = GB18030.decode(bytes);
    cow.into_owned()
}

fn read_text_file_smart(path: &Path) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    Some(decode_text_bytes(&bytes))
}

fn is_lrc_metadata_tag(inside: &str) -> bool {
    let Some((key, _)) = inside.split_once(':') else {
        return false;
    };
    matches!(
        key.trim().to_ascii_lowercase().as_str(),
        "ar" | "ti" | "al" | "au" | "by" | "re" | "ve" | "length" | "offset" | "tool" | "id"
    )
}

fn parse_lyrics_text(raw: &str) -> Vec<LyricLine> {
    let text = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let mut timed: Vec<LyricLine> = Vec::new();
    let mut plain: Vec<LyricLine> = Vec::new();
    let mut offset_sec: f64 = 0.0;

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
                } else if stamps.is_empty() && is_lrc_metadata_tag(inside) {
                    if let Some((k, v)) = inside.split_once(':') {
                        if k.trim().eq_ignore_ascii_case("offset") {
                            if let Ok(ms) = v.trim().parse::<f64>() {
                                if ms.is_finite() {
                                    offset_sec = ms / 1000.0;
                                }
                            }
                        }
                    }
                    cursor = "";
                    break;
                } else {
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
        // LRC spec: positive [offset:+ms] shifts lyric display earlier (subtracts from timestamp)
        if offset_sec != 0.0 {
            for line in &mut timed {
                if let Some(ts) = line.time_sec {
                    line.time_sec = Some((ts - offset_sec).max(0.0));
                }
            }
        }
        timed.sort_by(|a, b| a.time_sec.unwrap_or(0.0).total_cmp(&b.time_sec.unwrap_or(0.0)));
        timed
    } else {
        plain
    }
}

fn load_lyrics_file(path: &Path) -> Option<Vec<LyricLine>> {
    if !path.is_file() {
        return None;
    }
    let raw = read_text_file_smart(path)?;
    let parsed = parse_lyrics_text(&raw);
    (!parsed.is_empty()).then_some(parsed)
}

/// Loads and parses an explicit user-selected `.lrc` / `.txt` lyrics file.
pub fn load_lyrics_from_file(path_str: &str) -> Vec<LyricLine> {
    load_lyrics_file(Path::new(path_str)).unwrap_or_default()
}

/// Loads lyrics for a track using fallback priority:
/// 1. Same-directory `.lrc` sidecar file
/// 2. Embedded lyrics tag via `lofty`
/// 3. Same-directory `.txt` sidecar file
pub fn load_track_lyrics(path_str: &str) -> Vec<LyricLine> {
    let path = Path::new(path_str);

    // 1. Same-directory .lrc
    if let Some(lines) = load_lyrics_file(&path.with_extension("lrc")) {
        return lines;
    }

    // 2. Embedded lyrics via lofty
    if let Some(raw) = Probe::open(path)
        .ok()
        .and_then(|p| p.options(ParseOptions::new().read_properties(false)).read().ok())
        .and_then(|tagged| {
            tagged
                .primary_tag()
                .or_else(|| tagged.first_tag())
                .and_then(|tag| tag.get_string(&ItemKey::Lyrics).map(str::to_owned))
        })
    {
        let parsed = parse_lyrics_text(&raw);
        if !parsed.is_empty() {
            return parsed;
        }
    }

    // 3. Same-directory .txt fallback
    load_lyrics_file(&path.with_extension("txt")).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_lrc_applies_offset_and_preserves_inline_brackets() {
        let raw = "\
[ti:Test Song]
[ar:Tester]
[offset:500]
[00:10.00][Chorus: All] Hello World
[00:05.50][00:15.00]Repeated line
";
        let lines = parse_lyrics_text(raw);
        assert_eq!(lines.len(), 3);
        assert!((lines[0].time_sec.unwrap() - 5.0).abs() < 1e-6);
        assert_eq!(lines[0].text, "Repeated line");
        assert!((lines[1].time_sec.unwrap() - 9.5).abs() < 1e-6);
        assert_eq!(lines[1].text, "[Chorus: All] Hello World");
        assert!((lines[2].time_sec.unwrap() - 14.5).abs() < 1e-6);
        assert_eq!(lines[2].text, "Repeated line");
    }

    #[test]
    fn parse_lrc_supports_colon_centiseconds_and_hours() {
        assert!((parse_lrc_timestamp("01:23.45").unwrap() - 83.45).abs() < 1e-6);
        assert!((parse_lrc_timestamp("01:23:45").unwrap() - 83.45).abs() < 1e-6);
        assert!((parse_lrc_timestamp("01:02:03.50").unwrap() - 3723.5).abs() < 1e-6);
        assert!(parse_lrc_timestamp("ar:artist").is_none());
    }

    #[test]
    fn decode_text_bytes_handles_utf8_utf16le_and_gbk() {
        // UTF-8 with BOM
        let utf8_bom = [0xEF, 0xBB, 0xBF, b'O', b'K'];
        assert_eq!(decode_text_bytes(&utf8_bom), "OK");

        // UTF-16 LE with BOM: "你好" (0x4F60, 0x597D)
        let utf16_le = [0xFF, 0xFE, 0x60, 0x4F, 0x7D, 0x59];
        assert_eq!(decode_text_bytes(&utf16_le), "你好");

        // GBK/GB18030: "你好" = C4 E3 BA C3
        let gbk = [0xC4, 0xE3, 0xBA, 0xC3];
        assert_eq!(decode_text_bytes(&gbk), "你好");
    }

    #[test]
    fn save_track_tags_roundtrips_metadata_on_wav() {
        let dir = std::env::temp_dir().join(format!("kapok_tag_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let wav = dir.join("sample.wav");

        // Minimal valid 44-byte RIFF/WAVE header + 4 bytes of silent 16-bit mono PCM data
        let mut bytes = Vec::with_capacity(48);
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&40u32.to_le_bytes());
        bytes.extend_from_slice(b"WAVE");
        bytes.extend_from_slice(b"fmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes()); // PCM
        bytes.extend_from_slice(&1u16.to_le_bytes()); // mono
        bytes.extend_from_slice(&44100u32.to_le_bytes());
        bytes.extend_from_slice(&88200u32.to_le_bytes());
        bytes.extend_from_slice(&2u16.to_le_bytes());
        bytes.extend_from_slice(&16u16.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&4u32.to_le_bytes());
        bytes.extend_from_slice(&[0u8; 4]);
        fs::write(&wav, &bytes).unwrap();

        let dto = save_track_tags(
            &wav.to_string_lossy(),
            TrackTagUpdate {
                title: "星尘序曲".into(),
                artist: "Test Composer".into(),
                album: "Gallery Vol. 1".into(),
                composer: "J. S. Bach".into(),
                year: Some(2026),
                comment: "Mastered 24bit".into(),
                lyrics_file_path: None,
                cover_image_path: None,
            },
            &dir,
        )
        .expect("saving tags onto wav should succeed");

        assert_eq!(dto.title, "星尘序曲");
        assert_eq!(dto.artist, "Test Composer");
        assert_eq!(dto.album, "Gallery Vol. 1");
        assert_eq!(dto.year, Some(2026));

        let detail = read_track_tags(&wav.to_string_lossy()).expect("reading full tags should succeed");
        assert_eq!(detail.title, "星尘序曲");
        assert_eq!(detail.artist, "Test Composer");
        assert_eq!(detail.album, "Gallery Vol. 1");
        assert_eq!(detail.comment, "Mastered 24bit");

        let _ = fs::remove_dir_all(&dir);
    }
}
