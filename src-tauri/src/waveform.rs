use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::path::Path;
use std::time::UNIX_EPOCH;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

const POINTS: usize = 1200;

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

pub fn extract_peaks(path_str: &str, cache_dir: &Path) -> Option<Vec<f32>> {
    let path = Path::new(path_str);
    let key = cache_key(path)?;
    let wf_dir = cache_dir.join("waveforms");
    let cache_file = wf_dir.join(format!("{key}.json"));

    if cache_file.is_file() {
        if let Ok(raw) = fs::read_to_string(&cache_file) {
            if let Ok(peaks) = serde_json::from_str::<Vec<f32>>(&raw) {
                if !peaks.is_empty() {
                    return Some(peaks);
                }
            }
        }
    }

    let peaks = decode_peaks(path)?;
    let _ = fs::create_dir_all(&wf_dir);
    if let Ok(serialized) = serde_json::to_string(&peaks) {
        let _ = fs::write(&cache_file, serialized);
    }
    Some(peaks)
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
    let channels = track.codec_params.channels.map(|c| c.count()).unwrap_or(1).max(1);
    let total_frames = track.codec_params.n_frames;

    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .ok()?;

    // Downsample directly into buckets when total frame count is known; otherwise collect chunk peaks
    let mut bucket_peaks = vec![0.0_f32; POINTS];
    let mut fallback_chunks: Vec<f32> = Vec::new();
    let mut seen_frames: u64 = 0;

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
        let ch = spec.channels.count().max(channels);
        let frames = decoded.frames();
        if frames == 0 {
            continue;
        }

        let mut sample_buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        sample_buf.copy_interleaved_ref(decoded);
        let samples = sample_buf.samples();

        if let Some(total) = total_frames.filter(|&t| t > 0) {
            for frame_idx in 0..frames {
                let abs_frame = seen_frames + frame_idx as u64;
                let bucket = ((abs_frame as f64 / total as f64) * POINTS as f64)
                    .floor()
                    .clamp(0.0, (POINTS - 1) as f64) as usize;
                let base = frame_idx * ch;
                let mut amp = 0.0_f32;
                for c in 0..ch {
                    if let Some(&s) = samples.get(base + c) {
                        amp = amp.max(s.abs());
                    }
                }
                if amp > bucket_peaks[bucket] {
                    bucket_peaks[bucket] = amp;
                }
            }
        } else {
            let mut chunk_max = 0.0_f32;
            for &s in samples {
                chunk_max = chunk_max.max(s.abs());
            }
            fallback_chunks.push(chunk_max);
        }

        seen_frames += frames as u64;
    }

    let mut result = if total_frames.filter(|&t| t > 0).is_some() {
        bucket_peaks
    } else if !fallback_chunks.is_empty() {
        let len = fallback_chunks.len();
        (0..POINTS)
            .map(|i| {
                let start = i * len / POINTS;
                let end = ((i + 1) * len / POINTS).max(start + 1).min(len);
                fallback_chunks[start..end]
                    .iter()
                    .copied()
                    .fold(0.0_f32, f32::max)
            })
            .collect()
    } else {
        return None;
    };

    let peak_max = result.iter().copied().fold(0.0_f32, f32::max);
    if peak_max <= 1e-6 {
        return None;
    }
    for v in &mut result {
        *v = (*v / peak_max).clamp(0.0, 1.0);
    }
    Some(result)
}
