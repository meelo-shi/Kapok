import { t, type Lang } from "../theme/i18n";
import type { Track, TrackTagKey } from "../types/player";

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = s < 10 ? `0${s}` : `${s}`;
  if (h > 0) {
    const mm = m < 10 ? `0${m}` : `${m}`;
    return `${h}:${mm}:${ss}`;
  }
  return `${m}:${ss}`;
}

export function normalizeCodecAlias(raw?: string): string {
  if (!raw) return "";
  const up = raw.trim().toUpperCase();
  if (up.includes("AAC")) return "AAC";
  if (up.includes("MONKEY") || up === "APE") return "APE";
  if (up.includes("SHORTEN") || up === "SHN") return "SHN";
  if (up.includes("MUSEPACK") || up === "MPC") return "MPC";
  if (up.includes("ALAC")) return "ALAC";
  if (up.includes("FLAC")) return "FLAC";
  if (up.includes("OPUS")) return "OPUS";
  if (up.includes("VORBIS") || up === "OGG") return "OGG";
  if (up.includes("WAVPACK") || up === "WV") return "WV";
  if (up.includes("PCM") || up === "WAV") return "WAV";
  if (up.includes("MPEG") && up.includes("3")) return "MP3";
  if (up.includes("DSD") || up.includes("DSF") || up.includes("DFF")) return "DSD";
  return up;
}

export function formatSampleRate(hz?: number): string {
  if (!hz || hz <= 0) return "";
  const khz = hz / 1000;
  return `${khz % 1 === 0 ? khz.toFixed(0) : khz.toFixed(1)}kHz`;
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)}GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  return `${Math.round(bytes / 1024)}KB`;
}

export function buildTrackTags(track: Track, enabled: TrackTagKey[], lang: Lang): string[] {
  const out: string[] = [];
  for (const key of enabled) {
    let val = "";
    switch (key) {
      case "codec":
        val = normalizeCodecAlias(track.codec);
        break;
      case "bits":
        if (track.bits && track.bits > 0) val = `${track.bits}bit`;
        break;
      case "sampleRate":
        val = formatSampleRate(track.sampleRate);
        break;
      case "bitrate":
        if (track.bitrate && track.bitrate > 0) val = `${track.bitrate}kbps`;
        break;
      case "channels":
        if (track.channels === 1) val = t(lang, "tagMono");
        else if (track.channels === 2) val = t(lang, "tagStereo");
        else if (track.channels && track.channels > 2) val = `${track.channels}ch`;
        break;
      case "encoding":
        if (track.encodingProfile && track.encodingProfile.trim()) {
          val = track.encodingProfile.trim();
        } else if (track.isLossless === true) {
          val = t(lang, "tagLossless");
        } else if (track.isLossless === false) {
          val = t(lang, "tagLossy");
        }
        break;
      case "fileSize":
        val = formatFileSize(track.fileSizeBytes);
        break;
      case "year":
        if (track.year && track.year > 0) val = String(track.year);
        break;
      case "genre":
        if (track.genre && track.genre.trim()) val = track.genre.trim();
        break;
    }
    if (val) out.push(val);
  }
  return out;
}

export function buildAudioSpec(track: Track | null): string {
  if (!track) return "";
  const parts: string[] = [];
  const codec = normalizeCodecAlias(track.codec);
  if (codec) parts.push(codec);
  const sr = formatSampleRate(track.sampleRate);
  if (sr) parts.push(sr);
  if (track.bits && track.bits > 0) parts.push(`${track.bits}bit`);
  else if (track.bitrate && track.bitrate > 0) parts.push(`${track.bitrate}kbps`);
  return parts.join(" · ");
}

/** Matches Zeotrope ui_player.js 40 dB logarithmic volume curve. */
export function linearToDb(lin: number): number {
  if (lin <= 0.001) return -100;
  if (lin >= 1) return 0;
  return Math.max(-100, Math.min(0, 40 * Math.log10(lin)));
}
