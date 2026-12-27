/**
 * @file Lightweight Spek-style audio spectrogram modal for inspecting high-frequency cutoff
 * (e.g. verifying genuine lossless vs. lossy transcoded audio) using backend FFT data.
 */
import { useEffect, useRef, useState } from "react";
import { formatTime } from "../lib/format";
import { backend } from "../lib/tauri";
import { t, type Lang } from "../theme/i18n";
import { IconClose } from "../theme/icons";
import type { SpectrogramData, Track } from "../types/player";

interface SpectrogramModalProps {
  track: Track;
  lang: Lang;
  onClose: () => void;
}

/** Inferno/Spek-inspired perceptual colormap for 0..=255 (-110 dB .. 0 dB). */
function colorForIntensity(v: number): [number, number, number] {
  const x = v / 255;
  if (x < 0.22) {
    const k = x / 0.22;
    return [Math.round(8 + k * 54), Math.round(6 + k * 8), Math.round(18 + k * 96)];
  }
  if (x < 0.5) {
    const k = (x - 0.22) / 0.28;
    return [Math.round(62 + k * 124), Math.round(14 + k * 34), Math.round(114 + k * 14)];
  }
  if (x < 0.78) {
    const k = (x - 0.5) / 0.28;
    return [Math.round(186 + k * 64), Math.round(48 + k * 110), Math.round(128 - k * 96)];
  }
  const k = (x - 0.78) / 0.22;
  return [Math.round(250 + k * 5), Math.round(158 + k * 92), Math.round(32 + k * 176)];
}

export function SpectrogramModal({ track, lang, onClose }: SpectrogramModalProps) {
  const [data, setData] = useState<SpectrogramData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    void backend.getSpectrogram(track.path).then((res) => {
      if (cancelled) return;
      setLoading(false);
      if (res.data) setData(res.data);
      else setError(res.error ?? "Unable to compute spectrogram");
    });
    return () => {
      cancelled = true;
    };
  }, [track.path]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !data) return;

    const padL = 44;
    const padR = 46;
    const padT = 12;
    const padB = 26;
    const cssW = 680;
    const cssH = 310;
    const plotW = cssW - padL - padR;
    const plotH = cssH - padT - padB;
    const dpr = window.devicePixelRatio || 1;

    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    // Dark neutral canvas background for accurate high-contrast dB reading
    ctx.fillStyle = "#0e1014";
    ctx.fillRect(0, 0, cssW, cssH);

    // Render spectrogram bins into an offscreen pixel buffer then scale smoothly into plot area
    const off = document.createElement("canvas");
    off.width = data.width;
    off.height = data.height;
    const octx = off.getContext("2d");
    if (octx) {
      const img = octx.createImageData(data.width, data.height);
      const px = img.data;
      for (let y = 0; y < data.height; y += 1) {
        // Flip vertically: y=0 at bottom (0 Hz), y=height-1 at top (Nyquist)
        const srcRow = data.height - 1 - y;
        for (let x = 0; x < data.width; x += 1) {
          const val = data.bins[srcRow * data.width + x] ?? 0;
          const [r, g, b] = colorForIntensity(val);
          const idx = (y * data.width + x) * 4;
          px[idx] = r;
          px[idx + 1] = g;
          px[idx + 2] = b;
          px[idx + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, padL, padT, plotW, plotH);
    }

    // Frequency gridlines (kHz)
    const maxKHz = data.maxFreqHz / 1000;
    const stepKHz = maxKHz > 30 ? 8 : maxKHz > 20 ? 4 : 2;
    ctx.font = "11px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";

    for (let khz = 0; khz <= maxKHz + 0.01; khz += stepKHz) {
      const y = padT + plotH * (1 - khz / maxKHz);
      const isCutoffRef = khz === 16 || khz === 20;
      ctx.strokeStyle = isCutoffRef ? "rgba(255, 255, 255, 0.24)" : "rgba(255, 255, 255, 0.1)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, Math.round(y) + 0.5);
      ctx.lineTo(padL + plotW, Math.round(y) + 0.5);
      ctx.stroke();

      ctx.fillStyle = isCutoffRef ? "#f0f1f4" : "#969aa4";
      ctx.fillText(`${khz}k`, padL - 6, y);
    }

    // Time ticks (mm:ss)
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#969aa4";
    const tickCount = 6;
    for (let i = 0; i <= tickCount; i += 1) {
      const ratio = i / tickCount;
      const x = padL + plotW * ratio;
      ctx.fillText(formatTime(data.durationSec * ratio), x, padT + plotH + 7);
    }

    // Right dB colorbar
    const barX = padL + plotW + 10;
    const barW = 10;
    for (let py = 0; py < plotH; py += 1) {
      const v = Math.round((1 - py / Math.max(1, plotH - 1)) * 255);
      const [r, g, b] = colorForIntensity(v);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(barX, padT + py, barW, 1.5);
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#969aa4";
    ctx.fillText("0dB", barX + barW + 4, padT + 4);
    ctx.fillText("-55", barX + barW + 4, padT + plotH / 2);
    ctx.fillText("-110", barX + barW + 4, padT + plotH - 4);

    // Crisp plot border
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.strokeRect(padL + 0.5, padT + 0.5, plotW - 1, plotH - 1);
  }, [data]);

  const specParts = [
    track.codec,
    track.bits ? `${track.bits}bit` : null,
    track.sampleRate ? `${Math.round(track.sampleRate / 100) / 10}kHz` : null,
    track.bitrate ? `${track.bitrate}kbps` : null,
  ].filter(Boolean);

  return (
    <div className="tag-modal-backdrop" onMouseDown={onClose}>
      <div
        className="spec-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t(lang, "specTitle")}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="tag-modal-head">
          <div style={{ minWidth: 0 }}>
            <h3 className="tag-modal-title">{t(lang, "specTitle")}</h3>
            <div className="spec-modal-sub">
              {track.title}
              {track.artist ? ` — ${track.artist}` : ""}
              {specParts.length > 0 ? ` · ${specParts.join(" · ")}` : ""}
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26, flexShrink: 0 }}
            onClick={onClose}
            aria-label={t(lang, "tipClose")}
          >
            <IconClose size={12} />
          </button>
        </div>

        <div className="spec-canvas-wrap">
          {loading ? (
            <div className="spec-state">{t(lang, "specAnalyzing")}</div>
          ) : error ? (
            <div className="spec-state error">{error}</div>
          ) : (
            <canvas ref={canvasRef} className="spec-canvas" />
          )}
        </div>

        <div className="spec-modal-foot">
          <span>{t(lang, "specHint")}</span>
        </div>
      </div>
    </div>
  );
}
