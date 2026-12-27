//! Lightweight Spek-style audio spectrogram generator using `symphonia` + pure-Rust Radix-2 FFT.
//!
//! Decodes audio to mono f32 PCM and computes a fixed-resolution STFT magnitude grid (`width` time
//! columns × `height` frequency bins from 0 Hz to Nyquist, quantized to `u8` over `-110..0 dB`)
//! so users can inspect true high-frequency rolloff (e.g. 16 kHz / 20 kHz lossy cutoffs) with
//! zero external dependencies.

use serde::Serialize;
use std::f32::consts::PI;
use std::fs::File;
use std::path::Path;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

const FFT_SIZE: usize = 512;
const FREQ_BINS: usize = FFT_SIZE / 2; // 256 bins: 0 .. Nyquist
const TARGET_COLS: usize = 420;
const MAX_STREAM_COLS: usize = 1200;
const MIN_DB: f32 = -110.0;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectrogramDto {
    pub width: usize,
    pub height: usize,
    pub sample_rate: u32,
    pub duration_sec: f64,
    pub max_freq_hz: u32,
    /// Row-major (`y * width + x`, where `y = 0` is 0 Hz and `y = height - 1` is Nyquist),
    /// quantized `0..=255` mapping `MIN_DB..=0 dB`.
    pub bins: Vec<u8>,
}

/// In-place iterative Radix-2 Cooley-Tukey FFT (`re.len() == im.len() == power of two`).
fn fft_in_place(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    debug_assert!(n.is_power_of_two() && im.len() == n);

    // Bit-reversal permutation
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    // Butterfly stages
    let mut len = 2usize;
    while len <= n {
        let half = len >> 1;
        let ang = -2.0 * PI / (len as f32);
        let wlen_re = ang.cos();
        let wlen_im = ang.sin();
        let mut i = 0;
        while i < n {
            let mut w_re = 1.0f32;
            let mut w_im = 0.0f32;
            for k in 0..half {
                let u_re = re[i + k];
                let u_im = im[i + k];
                let v_re = re[i + k + half] * w_re - im[i + k + half] * w_im;
                let v_im = re[i + k + half] * w_im + im[i + k + half] * w_re;
                re[i + k] = u_re + v_re;
                im[i + k] = u_im + v_im;
                re[i + k + half] = u_re - v_re;
                im[i + k + half] = u_im - v_im;
                let next_w_re = w_re * wlen_re - w_im * wlen_im;
                w_im = w_re * wlen_im + w_im * wlen_re;
                w_re = next_w_re;
            }
            i += len;
        }
        len <<= 1;
    }
}

struct SpectrogramCollector {
    sample_rate: u32,
    stride: usize,
    total_samples: u64,
    since_capture: usize,
    win_pos: usize,
    window: [f32; FFT_SIZE],
    hann: [f32; FFT_SIZE],
    re: [f32; FFT_SIZE],
    im: [f32; FFT_SIZE],
    raw_cols: Vec<[u8; FREQ_BINS]>,
}

impl SpectrogramCollector {
    fn new(sample_rate: u32, estimated_frames: Option<u64>) -> Self {
        let est = estimated_frames.unwrap_or(sample_rate as u64 * 240);
        let stride = (est / (TARGET_COLS as u64 * 2))
            .max(1)
            .min(usize::MAX as u64) as usize;
        let mut hann = [0.0f32; FFT_SIZE];
        for (i, h) in hann.iter_mut().enumerate() {
            *h = 0.5 * (1.0 - (2.0 * PI * (i as f32) / ((FFT_SIZE - 1) as f32)).cos());
        }
        Self {
            sample_rate,
            stride,
            total_samples: 0,
            since_capture: 0,
            win_pos: 0,
            window: [0.0f32; FFT_SIZE],
            hann,
            re: [0.0f32; FFT_SIZE],
            im: [0.0f32; FFT_SIZE],
            raw_cols: Vec::with_capacity(TARGET_COLS * 2),
        }
    }

    fn capture_window(&mut self) {
        let norm = (FFT_SIZE as f32) * 0.25;
        for i in 0..FFT_SIZE {
            let idx = (self.win_pos + i) & (FFT_SIZE - 1);
            self.re[i] = self.window[idx] * self.hann[i];
            self.im[i] = 0.0;
        }
        fft_in_place(&mut self.re, &mut self.im);

        let mut col = [0u8; FREQ_BINS];
        for (bin, slot) in col.iter_mut().enumerate() {
            let mag = (self.re[bin] * self.re[bin] + self.im[bin] * self.im[bin]).sqrt() / norm;
            let db = if mag > 1e-9 {
                20.0 * mag.log10()
            } else {
                MIN_DB
            };
            let t = ((db - MIN_DB) / (0.0 - MIN_DB)).clamp(0.0, 1.0);
            *slot = (t * 255.0).round() as u8;
        }
        self.raw_cols.push(col);

        // Keep memory strictly bounded (< ~350 KB) even for multi-hour 192 kHz tracks
        if self.raw_cols.len() >= MAX_STREAM_COLS {
            let mut merged = Vec::with_capacity(self.raw_cols.len() / 2 + 1);
            let mut i = 0;
            while i < self.raw_cols.len() {
                if i + 1 < self.raw_cols.len() {
                    let mut out = [0u8; FREQ_BINS];
                    for b in 0..FREQ_BINS {
                        out[b] = self.raw_cols[i][b].max(self.raw_cols[i + 1][b]);
                    }
                    merged.push(out);
                } else {
                    merged.push(self.raw_cols[i]);
                }
                i += 2;
            }
            self.raw_cols = merged;
            self.stride = self.stride.saturating_mul(2).max(1);
        }
    }

    fn push_sample(&mut self, sample: f32) {
        self.window[self.win_pos] = sample;
        self.win_pos = (self.win_pos + 1) & (FFT_SIZE - 1);
        self.total_samples += 1;
        if self.total_samples < FFT_SIZE as u64 {
            return;
        }
        if self.total_samples == FFT_SIZE as u64 {
            self.capture_window();
            self.since_capture = 0;
            return;
        }
        self.since_capture += 1;
        if self.since_capture >= self.stride {
            self.capture_window();
            self.since_capture = 0;
        }
    }

    fn finish(self) -> Result<SpectrogramDto, String> {
        if self.total_samples < FFT_SIZE as u64 || self.raw_cols.is_empty() {
            return Err("Audio stream too short to analyze".into());
        }
        let src_cols = self.raw_cols.len();
        let width = TARGET_COLS.min(src_cols).max(1);
        let mut bins = vec![0u8; width * FREQ_BINS];

        for x in 0..width {
            let start = x * src_cols / width;
            let end = ((x + 1) * src_cols / width).max(start + 1).min(src_cols);
            for b in 0..FREQ_BINS {
                let mut peak = 0u8;
                for col in &self.raw_cols[start..end] {
                    if col[b] > peak {
                        peak = col[b];
                    }
                }
                bins[b * width + x] = peak;
            }
        }

        Ok(SpectrogramDto {
            width,
            height: FREQ_BINS,
            sample_rate: self.sample_rate,
            duration_sec: if self.sample_rate > 0 {
                self.total_samples as f64 / self.sample_rate as f64
            } else {
                0.0
            },
            max_freq_hz: self.sample_rate / 2,
            bins,
        })
    }
}

#[cfg(test)]
fn build_spectrogram_from_pcm(mono: &[f32], sample_rate: u32) -> SpectrogramDto {
    let mut collector = SpectrogramCollector::new(sample_rate, Some(mono.len() as u64));
    for &s in mono {
        collector.push_sample(s);
    }
    collector.finish().expect("test pcm should produce spectrogram")
}

/// Decodes `path_str` via `symphonia` and computes a Spek-style spectrogram.
pub fn compute_spectrogram(path_str: &str) -> Result<SpectrogramDto, String> {
    let path = Path::new(path_str);
    let file = File::open(path).map_err(|e| format!("Failed to open audio file: {e}"))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|_| "Unsupported audio format for built-in spectrogram".to_string())?;

    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| "No decodable audio stream found".to_string())?;
    let track_id = track.id;
    let sample_rate = track.codec_params.sample_rate.unwrap_or(44_100);
    let estimated_frames = track.codec_params.n_frames;

    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|_| "Unsupported codec for built-in spectrogram".to_string())?;

    let mut collector = SpectrogramCollector::new(sample_rate, estimated_frames);
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(_)) | Err(SymphoniaError::ResetRequired) => break,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(_) => break,
        };
        let spec = *decoded.spec();
        let ch = spec.channels.count().max(1);
        let frames = decoded.frames();
        if frames == 0 {
            continue;
        }
        let buf = sample_buf.get_or_insert_with(|| SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        if buf.capacity() < decoded.capacity() {
            *buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        }
        buf.copy_interleaved_ref(decoded);
        let samples = buf.samples();
        for frame in samples.chunks_exact(ch) {
            let mut sum = 0.0f32;
            for &s in frame {
                sum += s;
            }
            collector.push_sample(sum / ch as f32);
        }
    }

    collector.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fft_detects_pure_4khz_sine_peak() {
        let sr = 44_100u32;
        let freq = 4_000.0f32;
        let mono: Vec<f32> = (0..4096)
            .map(|i| (2.0 * PI * freq * (i as f32) / (sr as f32)).sin())
            .collect();
        let spec = build_spectrogram_from_pcm(&mono, sr);
        assert_eq!(spec.height, FREQ_BINS);
        assert_eq!(spec.max_freq_hz, sr / 2);

        // Find strongest frequency bin in the middle column
        let mid_col = spec.width / 2;
        let mut best_bin = 0usize;
        let mut best_val = 0u8;
        for b in 0..spec.height {
            let v = spec.bins[b * spec.width + mid_col];
            if v > best_val {
                best_val = v;
                best_bin = b;
            }
        }
        let detected_hz = (best_bin as f32) * (sr as f32) / (FFT_SIZE as f32);
        assert!(
            (detected_hz - freq).abs() < 150.0,
            "expected peak near 4000 Hz, got {detected_hz} Hz (bin {best_bin}, val {best_val})"
        );
    }

    #[test]
    fn streaming_collector_decimates_cleanly_when_length_exceeds_estimate() {
        let sr = 48_000u32;
        let freq = 6_000.0f32;
        // Deliberately underestimate length (1024) while feeding 4000 samples with stride=1 to trigger decimation
        let mut collector = SpectrogramCollector::new(sr, Some(1024));
        let total_samples = 4000usize;
        for i in 0..total_samples {
            collector.push_sample((2.0 * PI * freq * (i as f32) / (sr as f32)).sin());
        }
        let spec = collector.finish().expect("decimated stream should succeed");
        assert_eq!(spec.width, TARGET_COLS);
        assert!((spec.duration_sec - (total_samples as f64 / sr as f64)).abs() < 1e-6);

        let mid_col = spec.width / 2;
        let mut best_bin = 0usize;
        let mut best_val = 0u8;
        for b in 0..spec.height {
            let v = spec.bins[b * spec.width + mid_col];
            if v > best_val {
                best_val = v;
                best_bin = b;
            }
        }
        let detected_hz = (best_bin as f32) * (sr as f32) / (FFT_SIZE as f32);
        assert!(
            (detected_hz - freq).abs() < 180.0,
            "expected peak near 6000 Hz after decimation, got {detected_hz} Hz"
        );
    }
}
