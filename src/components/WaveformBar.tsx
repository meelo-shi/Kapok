import { useEffect, useRef, useState } from "react";
import { formatTime } from "../lib/format";
import type { AccentId } from "../types/player";

const WAVE_COLORS: Record<"light" | "dark", { bg: readonly number[]; accents: Record<AccentId, readonly number[]> }> = {
  light: {
    bg: [214, 212, 208],
    accents: {
      orange: [232, 138, 46],
      sage: [79, 143, 114],
      slate: [77, 126, 168],
      rose: [199, 93, 99],
      plum: [127, 108, 168],
      graphite: [92, 97, 105],
    },
  },
  dark: {
    bg: [66, 71, 80],
    accents: {
      orange: [240, 147, 54],
      sage: [99, 179, 142],
      slate: [108, 160, 204],
      rose: [224, 122, 128],
      plum: [161, 142, 209],
      graphite: [163, 169, 179],
    },
  },
};

function easeInOutSmooth(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

interface WaveformBarProps {
  positionSec: number;
  durationSec: number;
  peaks: number[] | null;
  waveformEnabled: boolean;
  theme: "light" | "dark";
  accent: AccentId;
  onSeek: (sec: number) => void;
}

export function WaveformBar({
  positionSec,
  durationSec,
  peaks,
  waveformEnabled,
  theme,
  accent,
  onSeek,
}: WaveformBarProps) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const prevLookRef = useRef<{ theme: "light" | "dark"; accent: AccentId }>({ theme, accent });

  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [hoverRatio, setHoverRatio] = useState(0);
  const [hoverClientX, setHoverClientX] = useState(0);

  const progress = durationSec > 0 ? Math.max(0, Math.min(1, positionSec / durationSec)) : 0;
  const activeRatio = dragging ? hoverRatio : progress;
  const showWave = waveformEnabled && (expanded || dragging) && !!peaks && peaks.length > 0;

  // Draw single-sided upward rounded waveform bars (680ms smooth RGB fade on theme/accent switch)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !peaks || peaks.length === 0) {
      prevLookRef.current = { theme, accent };
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      prevLookRef.current = { theme, accent };
      return;
    }

    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const lerpCol = (a: readonly number[], b: readonly number[], t: number) =>
      `rgb(${Math.round(a[0] + (b[0] - a[0]) * t)}, ${Math.round(a[1] + (b[1] - a[1]) * t)}, ${Math.round(a[2] + (b[2] - a[2]) * t)})`;

    const draw = (waveBg: string, wavePlayed: string) => {
      ctx.clearRect(0, 0, rect.width, rect.height);
      const barW = 2.5;
      const gap = 2;
      const step = barW + gap;
      const count = Math.floor(rect.width / step);
      const maxH = rect.height - 6;

      for (let i = 0; i < count; i++) {
        const ratio = i / Math.max(1, count - 1);
        const peakIdx = Math.min(peaks.length - 1, Math.floor(ratio * peaks.length));
        const amp = Math.max(0.08, Math.min(1, peaks[peakIdx] ?? 0));
        const bh = amp * maxH;
        const bx = i * step;
        const by = rect.height - bh;
        ctx.fillStyle = ratio <= activeRatio ? wavePlayed : waveBg;
        ctx.beginPath();
        ctx.roundRect(bx, by, barW, bh, barW / 2);
        ctx.fill();
      }
    };

    const prevLook = prevLookRef.current;
    prevLookRef.current = { theme, accent };
    const toBg = WAVE_COLORS[theme].bg;
    const toPlayed = WAVE_COLORS[theme].accents[accent];

    let rafId = 0;
    if (prevLook.theme !== theme || prevLook.accent !== accent) {
      const fromBg = WAVE_COLORS[prevLook.theme].bg;
      const fromPlayed = WAVE_COLORS[prevLook.theme].accents[prevLook.accent];
      const start = performance.now();
      const dur = 1500;
      const tick = (now: number) => {
        const p = Math.min(1, (now - start) / dur);
        const eased = easeInOutSmooth(p);
        draw(lerpCol(fromBg, toBg, eased), lerpCol(fromPlayed, toPlayed, eased));
        if (p < 1) rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    } else {
      draw(lerpCol(toBg, toBg, 1), lerpCol(toPlayed, toPlayed, 1));
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [peaks, activeRatio, showWave, theme, accent]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const ratioFromClientX = (clientX: number) => {
    const el = anchorRef.current;
    if (!el) return { ratio: 0, x: 0, width: 1 };
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    return { ratio: rect.width > 0 ? x / rect.width : 0, x, width: rect.width };
  };

  const handlePointerEnter = (e: React.PointerEvent) => {
    const { ratio, x } = ratioFromClientX(e.clientX);
    setHoverRatio(ratio);
    setHoverClientX(x);
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    // 90ms hover debounce prevents accidental expansion during mouse pass-through
    hoverTimerRef.current = window.setTimeout(() => setExpanded(true), 90);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const { ratio, x } = ratioFromClientX(e.clientX);
    setHoverRatio(ratio);
    setHoverClientX(x);
    if (dragging && durationSec > 0) {
      onSeek(ratio * durationSec);
    }
  };

  const handlePointerLeave = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (!dragging) setExpanded(false);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || durationSec <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { ratio, x } = ratioFromClientX(e.clientX);
    setHoverRatio(ratio);
    setHoverClientX(x);
    setDragging(true);
    setExpanded(true);
    onSeek(ratio * durationSec);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(false);
  };

  const width = anchorRef.current?.clientWidth || window.innerWidth;
  const clampedTipX = Math.max(48, Math.min(width - 48, hoverClientX));
  const tipBottomOffset = showWave ? 58 : 16;

  return (
    <div ref={anchorRef} className="seekbar-anchor">
      {/* Upward single-sided waveform overlay (zero layout jump) */}
      <div
        className="seekbar-wave-overlay"
        style={{
          opacity: showWave ? 1 : 0,
          transform: showWave ? "scaleY(1)" : "scaleY(0.15)",
          transition: "opacity 180ms ease, transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
      >
        <canvas ref={canvasRef} />
      </div>

      {/* Resting thin line + dot */}
      <div className="seekbar-base">
        <div className="seekbar-played" style={{ width: `${activeRatio * 100}%` }} />
        <div className="seekbar-dot" style={{ left: `${activeRatio * 100}%` }} />
      </div>

      {/* Bottom edge resting times (fade out when hovered/dragging) */}
      <div className="seekbar-times" style={{ opacity: expanded || dragging ? 0 : 1 }}>
        <span>{formatTime(positionSec)}</span>
        <span>{formatTime(durationSec)}</span>
      </div>

      {/* Cursor-tracking floating orange time capsule */}
      {(expanded || dragging) && durationSec > 0 && (
        <>
          <div className="seekbar-tooltip" style={{ left: clampedTipX, bottom: tipBottomOffset }}>
            {formatTime(hoverRatio * durationSec)} / {formatTime(durationSec)}
          </div>
          <div
            className="seekbar-tooltip-arrow"
            style={{ left: hoverClientX, bottom: tipBottomOffset - 4 }}
          />
        </>
      )}

      {/* Pointer hot zone */}
      <div
        className="seekbar-hit"
        onPointerEnter={handlePointerEnter}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
      />
    </div>
  );
}
