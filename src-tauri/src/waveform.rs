//! Audio waveform peak extractor and disk cache.
//!
//! Decodes audio streams via `symphonia` into fixed-size frame blocks, resamples peaks to a
//! normalized 1200-point envelope (robust against inaccurate VBR `n_frames` headers), and persists
//! results atomically under `cache_dir/waveforms/` with per-key weak-lock deduplication.

use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::UNIX_EPOCH;
use symphonia::core::audio::{SampleBuffer, SignalSpec};
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

const POINTS: usize = 1200;

fn key_lock(key: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Weak<Mutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = guard.get(key).and_then(Weak::upgrade) {
        return existing;
    }
    if guard.len() > 128 {
        guard.retain(|_, w| w.strong_count() > 0);
    }
    let fresh = Arc::new(Mutex::new(()));
    guard.insert(key.to_string(), Arc::downgrade(&fresh));
    fresh
}

fn cache_key(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    let size = meta.len();
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hasher = Sha256::new();
    hasher.update(format!("{}|{}|{}", path.to_string_lossy(), size, mtime).as_bytes());
    Some(format!("{:x}", hasher.finalize())[..24].to_string())
}

fn read_cached_peaks(cache_file: &Path) -> Option<Vec<f32>> {
    if !cache_file.is_file() {
        return None;
    }
    let raw = fs::read_to_string(cache_file).ok()?;
    let peaks = serde_json::from_str::<Vec<f32>>(&raw).ok()?;
    if peaks.is_empty() {
        None
    } else {
        Some(peaks)
    }
}

fn write_cache_atomic(cache_file: &Path, serialized: &str) {
    let Some(parent) = cache_file.parent() else {
        return;
    };
    if fs::create_dir_all(parent).is_err() {
        return;
    }
    static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(
        "{}.{}.{}.tmp",
        cache_file.file_name().and_then(|n| n.to_str()).unwrap_or("wf"),
        std::process::id(),
        seq
    );
    let tmp_path = parent.join(tmp_name);
    if fs::write(&tmp_path, serialized).is_ok() && fs::rename(&tmp_path, cache_file).is_err() {
        // On Windows, rename fails if target already exists; fall back to replace
        let _ = fs::remove_file(cache_file);
        if fs::rename(&tmp_path, cache_file).is_err() {
            let _ = fs::remove_file(&tmp_path);
        }
    }
}

/// Extracts (or loads from disk cache) a normalized 1200-point waveform amplitude envelope for
/// `path_str`. Concurrent requests for the same file share a single decode via `key_lock`.
pub fn extract_peaks(path_str: &str, cache_dir: &Path) -> Option<Vec<f32>> {
    let path = Path::new(path_str);
    let key = cache_key(path)?;
    let wf_dir = cache_dir.join("waveforms");
    let cache_file = wf_dir.join(format!("{key}.json"));

    if let Some(peaks) = read_cached_peaks(&cache_file) {
        return Some(peaks);
    }

    // Deduplicate concurrent decodes of the same file
    let lock = key_lock(&key);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());

    if let Some(peaks) = read_cached_peaks(&cache_file) {
        return Some(peaks);
    }

    let peaks = decode_peaks(path)?;
    if let Ok(serialized) = serde_json::to_string(&peaks) {
        write_cache_atomic(&cache_file, &serialized);
    }
    Some(peaks)
}

fn resample_blocks(blocks: &[f32], target_points: usize) -> Option<Vec<f32>> {
    if blocks.is_empty() || target_points == 0 {
        return None;
    }
    let len = blocks.len();
    let mut result: Vec<f32> = (0..target_points)
        .map(|i| {
            let start = i * len / target_points;
            let end = ((i + 1) * len / target_points).max(start + 1).min(len);
            blocks[start..end].iter().copied().fold(0.0_f32, f32::max)
        })
        .collect();

    let peak_max = result.iter().copied().fold(0.0_f32, f32::max);
    if peak_max <= 1e-6 {
        return None;
    }
    for v in &mut result {
        *v = (*v / peak_max).clamp(0.0, 1.0);
    }
    Some(result)
}

fn decode_peaks(path: &Path) -> Option<Vec<f32>> {
    let file = File::open(path).ok()?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .ok()?;
    let mut format = probed.format;

    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)?;
    let track_id = track.id;

    // Choose a fine block granularity (~8x target points when n_frames is known,
    // or 256 frames when unknown) so we never rely on VBR n_frames as a hard bound.
    let block_frames: usize = track
        .codec_params
        .n_frames
        .filter(|&n| n > 0)
        .map(|n| (n / (POINTS * 8) as u64).clamp(64, 2048) as usize)
        .unwrap_or(256);

    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .ok()?;

    let mut sample_buf: Option<(SignalSpec, usize, SampleBuffer<f32>)> = None;
    let mut blocks: Vec<f32> = Vec::with_capacity(POINTS * 8);
    let mut cur_block_max: f32 = 0.0;
    let mut cur_block_frames: usize = 0;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(Error::IoError(err)) if err.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(Error::ResetRequired) => break,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(Error::DecodeError(_)) => continue,
            Err(_) => break,
        };

        let spec = *decoded.spec();
        let ch = spec.channels.count().max(1);
        let frames = decoded.frames();
        if frames == 0 {
            continue;
        }
        let needed_cap = decoded.capacity();

        // Reuse SampleBuffer across packets whenever spec matches and capacity is sufficient
        let needs_alloc = match &sample_buf {
            Some((prev_spec, prev_cap, _)) => *prev_spec != spec || *prev_cap < needed_cap,
            None => true,
        };
        if needs_alloc {
            sample_buf = Some((
                spec,
                needed_cap,
                SampleBuffer::<f32>::new(needed_cap as u64, spec),
            ));
        }

        let buf = &mut sample_buf.as_mut().unwrap().2;
        buf.copy_interleaved_ref(decoded);
        let samples = buf.samples();

        for frame_idx in 0..frames {
            let base = frame_idx * ch;
            let mut amp = 0.0_f32;
            for c in 0..ch {
                if let Some(&s) = samples.get(base + c) {
                    amp = amp.max(s.abs());
                }
            }
            if amp > cur_block_max {
                cur_block_max = amp;
            }
            cur_block_frames += 1;
            if cur_block_frames >= block_frames {
                blocks.push(cur_block_max);
                cur_block_max = 0.0;
                cur_block_frames = 0;
            }
        }
    }

    if cur_block_frames > 0 {
        blocks.push(cur_block_max);
    }

    resample_blocks(&blocks, POINTS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resample_blocks_normalizes_and_handles_short_and_silent() {
        assert!(resample_blocks(&[], POINTS).is_none());
        assert!(resample_blocks(&[0.0, 0.0, 0.0], POINTS).is_none());

        let ramp: Vec<f32> = (1..=2400).map(|i| i as f32 / 4800.0).collect();
        let res = resample_blocks(&ramp, POINTS).unwrap();
        assert_eq!(res.len(), POINTS);
        assert!((res[POINTS - 1] - 1.0).abs() < 1e-5);
        assert!(res[0] < res[POINTS - 1]);
    }

    #[test]
    fn atomic_cache_write_and_overwrite_succeeds() {
        let dir = std::env::temp_dir().join(format!("kapok_wf_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let target = dir.join("waveforms").join("sample.json");

        write_cache_atomic(&target, "[0.1,0.5,1.0]");
        assert_eq!(read_cached_peaks(&target).unwrap(), vec![0.1, 0.5, 1.0]);

        // Overwriting an existing cache file must also work cleanly on Windows
        write_cache_atomic(&target, "[0.2,0.8,1.0]");
        assert_eq!(read_cached_peaks(&target).unwrap(), vec![0.2, 0.8, 1.0]);

        let _ = fs::remove_dir_all(&dir);
    }
}
