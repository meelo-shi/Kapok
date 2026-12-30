/**
 * @file Full-body Now Playing detail overlay pairing ambient-blurred cover art with
 * auto-scrolling synced lyrics, cover-wheel navigation, and horizontal track slides.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { winStartDragging, winToggleMaximize } from "../lib/tauri";
import { t, type Lang } from "../theme/i18n";
import {
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconDiscPlaceholder,
  IconLyrics,
  IconTrash,
} from "../theme/icons";
import type { ContextMenuEntry, LyricLine, Track } from "../types/player";
import type { PlayerStore } from "../state/useStore";
import { WindowControls } from "./WindowControls";

interface NowPlayingSlideData {
  key: string;
  track: Track | null;
  lyrics: LyricLine[];
}

interface SlideTransitionState {
  seq: number;
  outgoing: NowPlayingSlideData;
  incoming: NowPlayingSlideData;
  dir: 1 | -1;
}

const SLIDE_DURATION_MS = 460;
const CLOSE_UNMOUNT_MS = 260;

interface LyricsPaneProps {
  track: Track | null;
  lyrics: LyricLine[];
  lang: Lang;
  positionSec: number;
  hasCustomLyrics: boolean;
  onSeek: (sec: number) => void;
  onImportLyrics: (trackId: string) => void;
  onResetLyrics: (trackId: string) => void;
  onContextMenu: (x: number, y: number, entries: ContextMenuEntry[]) => void;
}

function NowPlayingLyricsPane({
  track,
  lyrics,
  lang,
  positionSec,
  hasCustomLyrics,
  onSeek,
  onImportLyrics,
  onResetLyrics,
  onContextMenu,
}: LyricsPaneProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  const manualScrollUntilRef = useRef(0);
  const lastActiveTsRef = useRef<number | null>(null);

  useEffect(() => {
    lastActiveTsRef.current = null;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [track?.id]);

  const activeTimestamp = useMemo(() => {
    let best: number | null = null;
    for (const line of lyrics) {
      if (line.timeSec === null) continue;
      if (line.timeSec <= positionSec + 0.08) {
        if (best === null || line.timeSec > best) best = line.timeSec;
      }
    }
    return best;
  }, [lyrics, positionSec]);

  // Smooth auto-scroll active lyric toward ~36% from top unless user scrolled manually
  useEffect(() => {
    if (activeTimestamp === null) return;
    if (lastActiveTsRef.current === activeTimestamp) return;
    lastActiveTsRef.current = activeTimestamp;
    if (Date.now() < manualScrollUntilRef.current) return;
    const container = scrollRef.current;
    const lineEl = activeLineRef.current;
    if (!container || !lineEl) return;
    const targetTop = lineEl.offsetTop - container.clientHeight * 0.44 + lineEl.clientHeight / 2;
    container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [activeTimestamp]);

  let assignedActiveRef = false;
  const isCurrent = true;
  const frame = { key: track?.id ?? "__idle__", lyrics };

  return (
    <div
      className="now-playing-lyrics-pane"
      onContextMenu={(e) => {
        if (!track) return;
        e.preventDefault();
        e.stopPropagation();
        const entries: ContextMenuEntry[] = [
          {
            id: "import-lyrics",
            label: t(lang, "loadLyrics"),
            icon: <IconLyrics size={14} />,
            onClick: () => onImportLyrics(track.id),
          },
        ];
        if (hasCustomLyrics) {
          entries.push({
            id: "reset-lyrics",
            label: t(lang, "resetLyrics"),
            danger: true,
            separatorBefore: true,
            icon: <IconTrash size={14} />,
            onClick: () => onResetLyrics(track.id),
          });
        }
        onContextMenu(e.clientX, e.clientY, entries);
      }}
    >
      {track && (
        <div className="now-playing-meta-head">
          <h2 className="now-playing-title">{track.title}</h2>
          {(track.artist || track.album) && (
            <p className="now-playing-sub">
              {[track.artist, track.album].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
      )}

      <div
        ref={scrollRef}
        className="now-playing-lyrics-scroll scroll-area"
        onWheel={() => {
          manualScrollUntilRef.current = Date.now() + 3500;
        }}
          onPointerDown={() => {
            manualScrollUntilRef.current = Date.now() + 3500;
          }}
        >
          {frame.lyrics.length === 0 ? (
            <div className="lyrics-empty-state">
              <span style={{ fontSize: 13, color: "var(--text-muted)" }}>{t(lang, "noLyrics")}</span>
              {isCurrent && track && (
                <button
                  type="button"
                  className="empty-btn"
                  onClick={() => onImportLyrics(track.id)}
                >
                  <IconLyrics size={14} />
                  {t(lang, "loadLyrics")}
                </button>
              )}
            </div>
          ) : (
            frame.lyrics.map((line, idx) => {
              const isActive =
                isCurrent &&
                line.timeSec !== null &&
                activeTimestamp !== null &&
                Math.abs(line.timeSec - activeTimestamp) < 0.01;
              const attachRef = isActive && !assignedActiveRef;
              if (attachRef) assignedActiveRef = true;
              return (
                <button
                  key={`${frame.key}_${idx}_${line.timeSec ?? "p"}`}
                  ref={attachRef ? activeLineRef : undefined}
                  type="button"
                  className={`lyric-line${isActive ? " active" : ""}`}
                  onClick={() => {
                    if (isCurrent && line.timeSec !== null) onSeek(line.timeSec);
                  }}
                >
                  {line.text || " "}
                </button>
              );
            })
          )}
      </div>
    </div>
  );
}

interface NowPlayingViewProps {
  store: PlayerStore;
  settingsOpen: boolean;
  onToggleSettings: (anchor: DOMRect) => void;
  onContextMenu: (x: number, y: number, entries: ContextMenuEntry[]) => void;
}

export function NowPlayingView({
  store,
  settingsOpen,
  onToggleSettings,
  onContextMenu,
}: NowPlayingViewProps) {
  const {
    currentTrack,
    lyrics,
    playback,
    settings,
    nowPlayingOpen,
    slideDirHint,
    activePlaylist,
    playlists,
  } = store;
  const lang = settings.lang;

  const [mounted, setMounted] = useState(nowPlayingOpen);
  const [visible, setVisible] = useState(false);
  const [hoverArt, setHoverArt] = useState(false);
  const [slide, setSlide] = useState<SlideTransitionState | null>(null);
  const [lyricsPct, setLyricsPct] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("kapok-np-lyrics-pct"));
      if (Number.isFinite(saved) && saved >= 18 && saved <= 50) return saved;
    } catch {
      // ignore
    }
    return 26;
  });
  const [resizingLyrics, setResizingLyrics] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const lastFrameRef = useRef<NowPlayingSlideData>({
    key: currentTrack?.id ?? "__idle__",
    track: currentTrack,
    lyrics,
  });
  const slideTimerRef = useRef<number | null>(null);
  const slideSeqRef = useRef(0);
  const wheelCooldownRef = useRef(0);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  // Smooth open/close mount lifecycle (240ms slide-up + fade)
  useEffect(() => {
    if (nowPlayingOpen) {
      setMounted(true);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setVisible(true));
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    }
    setVisible(false);
    const timer = window.setTimeout(() => {
      setMounted(false);
      setSlide(null);
    }, CLOSE_UNMOUNT_MS);
    return () => window.clearTimeout(timer);
  }, [nowPlayingOpen]);

  // Keep current frame lyrics fresh without restarting the slide animation
  useEffect(() => {
    const curKey = currentTrack?.id ?? "__idle__";
    if (lastFrameRef.current.key === curKey) {
      lastFrameRef.current = { key: curKey, track: currentTrack, lyrics };
      setSlide((prev) =>
        prev && prev.incoming.key === curKey
          ? { ...prev, incoming: { key: curKey, track: currentTrack, lyrics } }
          : prev,
      );
    }
  }, [currentTrack, lyrics]);

  // Trigger GPU-composited book-page slide when track changes while Now Playing overlay is open
  useEffect(() => {
    const nextKey = currentTrack?.id ?? "__idle__";
    const prevFrame = lastFrameRef.current;
    if (prevFrame.key === nextKey) return;

    const nextFrame: NowPlayingSlideData = {
      key: nextKey,
      track: currentTrack,
      lyrics,
    };

    if (!nowPlayingOpen || !mounted || !currentTrack || !prevFrame.track) {
      lastFrameRef.current = nextFrame;
      setSlide(null);
      return;
    }

    const hintValid = Date.now() - slideDirHint.at < 1400;
    const dir: 1 | -1 = hintValid ? slideDirHint.dir : 1;

    if (slideTimerRef.current !== null) {
      window.clearTimeout(slideTimerRef.current);
      slideTimerRef.current = null;
    }
    lastFrameRef.current = nextFrame;
    const seq = ++slideSeqRef.current;
    setSlide({ seq, outgoing: prevFrame, incoming: nextFrame, dir });

    slideTimerRef.current = window.setTimeout(() => {
      slideTimerRef.current = null;
      setSlide((cur) => (cur && cur.seq === seq ? null : cur));
    }, SLIDE_DURATION_MS + 30);
  }, [currentTrack?.id, nowPlayingOpen, mounted]);

  useEffect(() => {
    return () => {
      if (slideTimerRef.current !== null) {
        window.clearTimeout(slideTimerRef.current);
        slideTimerRef.current = null;
      }
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  if (!mounted) return null;

  const playingPlaylist =
    (playback.currentPlaylistId && playlists.find((p) => p.id === playback.currentPlaylistId)) ||
    activePlaylist;
  const canNavigate = playingPlaylist.trackIds.length > 1;

  const handleCoverWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!canNavigate) return;
    const now = Date.now();
    if (now < wheelCooldownRef.current || Math.abs(e.deltaY) < 12) return;
    wheelCooldownRef.current = now + 120;
    store.stepTrack(e.deltaY > 0 ? 1 : -1);
  };

  const currentFrameData: NowPlayingSlideData = {
    key: currentTrack?.id ?? "__idle__",
    track: currentTrack,
    lyrics,
  };

  const handleStartResize = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const overlayEl = overlayRef.current;
    if (!overlayEl) return;
    resizeCleanupRef.current?.();
    setResizingLyrics(true);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    let latestPct = lyricsPct;

    const onMove = (ev: MouseEvent) => {
      const rect = overlayEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rightPx = rect.right - ev.clientX;
      const rawPct = (rightPx / rect.width) * 100;
      latestPct = Math.max(18, Math.min(50, rawPct));
      setLyricsPct(latestPct);
    };

    const cleanup = (persist: boolean) => {
      setResizingLyrics(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", onBlur);
      resizeCleanupRef.current = null;
      if (persist) {
        try {
          localStorage.setItem("kapok-np-lyrics-pct", latestPct.toFixed(2));
        } catch {
          // ignore
        }
      }
    };

    const onUp = () => cleanup(true);
    const onBlur = () => cleanup(true);
    resizeCleanupRef.current = () => cleanup(false);

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", onBlur);
  };

  return (
    <div
      ref={overlayRef}
      className={`now-playing-overlay ${visible ? "open" : "closed"}`}
      style={{ ["--np-lyrics-pct" as string]: `${lyricsPct}%` }}
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        setHoverArt(e.clientX - rect.left < rect.width * ((100 - lyricsPct) / 100));
      }}
      onMouseLeave={() => setHoverArt(false)}
    >
      <div
        className="now-playing-topbar"
        onMouseDown={(e) => {
          if (e.button === 0 && !(e.target as HTMLElement).closest("button")) {
            void winStartDragging();
          }
        }}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest("button")) {
            void winToggleMaximize();
          }
        }}
      >
        <button
          type="button"
          className="icon-btn"
          style={{ background: "var(--now-playing-arrow-bg)", backdropFilter: "blur(8px)" }}
          title={t(lang, "tipCloseDetails")}
          onClick={() => store.setNowPlayingOpen(false)}
        >
          <IconChevronDown size={16} />
        </button>
        <WindowControls
          lang={lang}
          settingsOpen={settingsOpen}
          onToggleSettings={onToggleSettings}
        />
      </div>

      <div className="now-playing-stage now-playing-split">
        {/* Left ~74%: Cover frame with in-frame book-page slide-over */}
        <div ref={stageRef} className="now-playing-art-pane" onWheel={handleCoverWheel}>
          <div className="now-playing-cover-frame">
            {(slide
              ? [
                  {
                    key: `out_${slide.seq}_${slide.outgoing.key}`,
                    frame: slide.outgoing,
                    className: `now-playing-cover-layer ${slide.dir === 1 ? "outgoing-next" : "outgoing-prev"}`,
                    zIndex: 1,
                  },
                  {
                    key: `cover_${slide.incoming.key}`,
                    frame: slide.incoming,
                    className: `now-playing-cover-layer ${slide.dir === 1 ? "incoming-next" : "incoming-prev"}`,
                    zIndex: 2,
                  },
                ]
              : [
                  {
                    key: `cover_${currentFrameData.key}`,
                    frame: currentFrameData,
                    className: "now-playing-cover-layer",
                    zIndex: 1,
                  },
                ]
            ).map((layer) => (
              <div key={layer.key} className={layer.className} style={{ zIndex: layer.zIndex }}>
                {layer.frame.track?.coverUrl ? (
                  <img src={layer.frame.track.coverUrl} alt={layer.frame.track.title} />
                ) : (
                  <IconDiscPlaceholder size={112} />
                )}
              </div>
            ))}
          </div>

          {canNavigate && (
            <>
              <button
                type="button"
                className={`now-playing-nav-arrow prev${hoverArt ? " visible" : ""}`}
                title={t(lang, "tipPrev")}
                onClick={() => store.stepTrack(-1)}
              >
                <IconChevronLeft size={18} />
              </button>
              <button
                type="button"
                className={`now-playing-nav-arrow next${hoverArt ? " visible" : ""}`}
                title={t(lang, "tipNext")}
                onClick={() => store.stepTrack(1)}
              >
                <IconChevronRight size={18} />
              </button>
            </>
          )}
        </div>

        {/* Draggable splitter between cover art and lyrics pane */}
        <div
          className={`now-playing-splitter${resizingLyrics ? " active" : ""}`}
          onMouseDown={handleStartResize}
        />

        {/* Right: Resizable stationary lyrics pane (updates content directly without sliding) */}
        <NowPlayingLyricsPane
          track={currentTrack}
          lyrics={lyrics}
          lang={lang}
          positionSec={playback.positionSec}
          hasCustomLyrics={!!(currentTrack && store.customLyrics[currentTrack.id])}
          onSeek={store.seekTo}
          onImportLyrics={(tid) => void store.importLyricsForTrack(tid)}
          onResetLyrics={store.clearCustomLyricsForTrack}
          onContextMenu={onContextMenu}
        />
      </div>
    </div>
  );
}
