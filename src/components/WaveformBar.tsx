/**
 * @file Two-state seekbar anchored to the top of PlayerBar: rests as a thin progress line and
 * expands upward into a rounded-bar Canvas waveform with a cursor-tracking time tooltip on hover
 * or drag (throttled seek IPC, ResizeObserver redraw, and continuous 1.5s theme-color fade).
 */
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
  const pointerInsideRef = useRef(false);
  const prevLookRef = useRef<{ theme: "light" | "dark"; accent: AccentId }>({ theme, accent });
  const fadeRef = useRef<{
    fromBg: readonly number[];
    fromPlayed: readonly number[];
    toBg: readonly number[];
    toPlayed: readonly number[];
    start: number;
  } | null>(null);
  const lastSeekAtRef = useRef(0);
  const lastSeekPosRef = useRef<number | null>(null);

  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [hoverRatio, setHoverRatio] = useState(0);
  const [hoverX, setHoverX] = useState(0);
  const [layoutTick, setLayoutTick] = useState(0);

  // Redraw canvas whenever container width changes (e.g. window resize / maximize / UI scale)
  useEffect(() => {
    const el = anchorRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setLayoutTick((v) => v + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const progress = durationSec > 0 ? Math.max(0, Math.min(1, positionSec / durationSec)) : 0;
  const activeRatio = dragging ? hoverRatio : progress;
  const showWave = waveformEnabled && (expanded || dragging) && !!peaks && peaks.length > 0;

  // Draw single-sided upward rounded waveform bars (1.5s smooth RGB fade on theme/accent switch)
  useEffect(() => {
    const canvas = canvasRef.current;
    const prevLook = prevLookRef.current;
    const lookChanged = prevLook.theme !== theme || prevLook.accent !== accent;
    const toBg = WAVE_COLORS[theme].bg;
    const toPlayed = WAVE_COLORS[theme].accents[accent];

    const lerpRgb = (a: readonly number[], b: readonly number[], t: number): [number, number, number] => [
      Math.round(a[0] + (b[0] - a[0]) * t),
      Math.round(a[1] + (b[1] - a[1]) * t),
      Math.round(a[2] + (b[2] - a[2]) * t),
    ];
    const toCss = (rgb: readonly number[]) => `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;

    if (lookChanged) {
      const now = performance.now();
      let fromBg = WAVE_COLORS[prevLook.theme].bg;
      let fromPlayed = WAVE_COLORS[prevLook.theme].accents[prevLook.accent];
      if (fadeRef.current) {
        const p = Math.min(1, (now - fadeRef.current.start) / 1500);
        const eased = easeInOutSmooth(p);
        fromBg = lerpRgb(fadeRef.current.fromBg, fadeRef.current.toBg, eased);
        fromPlayed = lerpRgb(fadeRef.current.fromPlayed, fadeRef.current.toPlayed, eased);
      }
      prevLookRef.current = { theme, accent };
      fadeRef.current = { fromBg, fromPlayed, toBg, toPlayed, start: now };
    }

    if (!canvas || !peaks || peaks.length === 0) return;

    // Use unscaled layout dimensions so CSS transform: scaleY(0.15) never squashes the backing canvas
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    if (cssW <= 0 || cssH <= 0) return;

    const rectW = canvas.getBoundingClientRect().width;
    const scaleHint = rectW > 0 ? Math.max(1, rectW / cssW) : 1;
    const dpr = (window.devicePixelRatio || 1) * scaleHint;

    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const draw = (waveBg: string, wavePlayed: string) => {
      ctx.clearRect(0, 0, cssW, cssH);
      const barW = 2.5;
      const gap = 2;
      const step = barW + gap;
      const count = Math.floor(cssW / step);
      const maxH = cssH - 6;

      for (let i = 0; i < count; i++) {
        const ratio = i / Math.max(1, count - 1);
        const peakIdx = Math.min(peaks.length - 1, Math.floor(ratio * peaks.length));
        const amp = Math.max(0.08, Math.min(1, peaks[peakIdx] ?? 0));
        const bh = amp * maxH;
        const bx = i * step;
        const by = cssH - bh;
        ctx.fillStyle = ratio <= activeRatio ? wavePlayed : waveBg;
        ctx.beginPath();
        ctx.roundRect(bx, by, barW, bh, barW / 2);
        ctx.fill();
      }
    };

    let rafId = 0;
    const activeFade = fadeRef.current;
    if (activeFade) {
      const dur = 1500;
      const tick = (now: number) => {
        const p = Math.min(1, (now - activeFade.start) / dur);
        const eased = easeInOutSmooth(p);
        draw(
          toCss(lerpRgb(activeFade.fromBg, activeFade.toBg, eased)),
          toCss(lerpRgb(activeFade.fromPlayed, activeFade.toPlayed, eased)),
        );
        if (p < 1) {
          rafId = requestAnimationFrame(tick);
        } else {
          fadeRef.current = null;
        }
      };
      tick(performance.now());
    } else {
      draw(toCss(toBg), toCss(toPlayed));
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [peaks, activeRatio, showWave, theme, accent, layoutTick]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  // Compute scale-invariant ratio plus local CSS pixel x inside .seekbar-anchor
  const ratioFromClientX = (clientX: number) => {
    const el = anchorRef.current;
    if (!el) return { ratio: 0, x: 0, width: 1 };
    const rect = el.getBoundingClientRect();
    const ratio = rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
    const localWidth = el.clientWidth || rect.width || 1;
    return { ratio, x: ratio * localWidth, width: localWidth };
  };

  const emitSeek = (targetSec: number, force = false) => {
    const now = performance.now();
    if (!force && now - lastSeekAtRef.current < 60) return;
    if (force && lastSeekPosRef.current !== null && Math.abs(lastSeekPosRef.current - targetSec) < 0.01) {
      return;
    }
    lastSeekAtRef.current = now;
    lastSeekPosRef.current = targetSec;
    onSeek(targetSec);
  };

  const handlePointerEnter = (e: React.PointerEvent) => {
    pointerInsideRef.current = true;
    const { ratio, x } = ratioFromClientX(e.clientX);
    setHoverRatio(ratio);
    setHoverX(x);
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    // 90ms hover debounce prevents accidental expansion during mouse pass-through
    hoverTimerRef.current = window.setTimeout(() => setExpanded(true), 90);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const { ratio, x } = ratioFromClientX(e.clientX);
    setHoverRatio(ratio);
    setHoverX(x);
    if (dragging && durationSec > 0) {
      emitSeek(ratio * durationSec, false);
    }
  };

  const handlePointerLeave = () => {
    pointerInsideRef.current = false;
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
    setHoverX(x);
    setDragging(true);
    setExpanded(true);
    lastSeekPosRef.current = null;
    emitSeek(ratio * durationSec, true);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const { ratio, x } = ratioFromClientX(e.clientX);
    setHoverRatio(ratio);
    setHoverX(x);
    if (durationSec > 0) {
      emitSeek(ratio * durationSec, true);
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
    if (!pointerInsideRef.current) {
      setExpanded(false);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
    setExpanded(false);
  };

  const width = anchorRef.current?.clientWidth || window.innerWidth;
  const clampedTipX = Math.max(48, Math.min(width - 48, hoverX));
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
            style={{ left: hoverX, bottom: tipBottomOffset - 4 }}
          />
        </>
      )}

      {/* Pointer hot zone (widens to cover full waveform height while expanded) */}
      <div
        className={`seekbar-hit${showWave ? " expanded-wave" : ""}`}
        onPointerEnter={handlePointerEnter}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      />
    </div>
  );
}
