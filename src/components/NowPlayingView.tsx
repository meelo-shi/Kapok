/**
 * @file Full-body Now Playing detail overlay pairing ambient-blurred cover art with
 * auto-scrolling synced lyrics, cover-wheel navigation, and horizontal track slides.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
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
  outgoing: NowPlayingSlideData;
  incoming: NowPlayingSlideData;
  dir: 1 | -1;
  progress: number; // 0 -> 1
}

const SLIDE_DURATION_MS = 420;
const CLOSE_UNMOUNT_MS = 260;
const SLIDE_GAP_PX = 24;

function easeOutCubic(p: number): number {
  const c = Math.max(0, Math.min(1, p));
  return 1 - Math.pow(1 - c, 3);
}

interface SlidePaneProps {
  frame: NowPlayingSlideData;
  isCurrent: boolean;
  lang: Lang;
  positionSec: number;
  hasCustomLyrics: boolean;
  style?: CSSProperties;
  onSeek: (sec: number) => void;
  onImportLyrics: (trackId: string) => void;
  onResetLyrics: (trackId: string) => void;
  onContextMenu: (x: number, y: number, entries: ContextMenuEntry[]) => void;
  onCoverWheel?: (e: React.WheelEvent<HTMLDivElement>) => void;
}

function NowPlayingSlidePane({
  frame,
  isCurrent,
  lang,
  positionSec,
  hasCustomLyrics,
  style,
  onSeek,
  onImportLyrics,
  onResetLyrics,
  onContextMenu,
  onCoverWheel,
}: SlidePaneProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  const manualScrollUntilRef = useRef(0);
  const lastActiveTsRef = useRef<number | null>(null);

  useEffect(() => {
    lastActiveTsRef.current = null;
  }, [frame.key]);

  const activeTimestamp = useMemo(() => {
    if (!isCurrent) return null;
    let best: number | null = null;
    for (const line of frame.lyrics) {
      if (line.timeSec === null) continue;
      if (line.timeSec <= positionSec + 0.08) {
        if (best === null || line.timeSec > best) best = line.timeSec;
      }
    }
    return best;
  }, [isCurrent, frame.lyrics, positionSec]);

  // Smooth auto-scroll active lyric toward ~36% from top unless user scrolled manually
  useEffect(() => {
    if (!isCurrent || activeTimestamp === null) return;
    if (lastActiveTsRef.current === activeTimestamp) return;
    lastActiveTsRef.current = activeTimestamp;
    if (Date.now() < manualScrollUntilRef.current) return;
    const container = scrollRef.current;
    const lineEl = activeLineRef.current;
    if (!container || !lineEl) return;
    const targetTop = lineEl.offsetTop - container.clientHeight * 0.36;
    container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [isCurrent, activeTimestamp]);

  const track = frame.track;
  let assignedActiveRef = false;

  return (
    <div className="now-playing-frame" style={style}>
      {/* Left ~74%: Cover art over soft ambient blurred backdrop */}
      <div className="now-playing-art-pane" onWheel={onCoverWheel}>
        {track?.coverUrl && (
          <div
            className="now-playing-blur-bg"
            style={{ backgroundImage: `url("${track.coverUrl}")` }}
          />
        )}
        <div className="now-playing-cover-frame">
          {track?.coverUrl ? (
            <img src={track.coverUrl} alt={track.title} />
          ) : (
            <IconDiscPlaceholder size={96} />
          )}
        </div>
        <div className="now-playing-art-edge-fade" />
      </div>

      {/* Right ~26%: Synced lyrics */}
      <div
        className="now-playing-lyrics-pane"
        onContextMenu={(e) => {
          if (!isCurrent || !track) return;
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

  const stageRef = useRef<HTMLDivElement>(null);
  const lastFrameRef = useRef<NowPlayingSlideData>({
    key: currentTrack?.id ?? "__idle__",
    track: currentTrack,
    lyrics,
  });
  const slideRafRef = useRef<number>(0);
  const wheelCooldownRef = useRef(0);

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

  // Trigger horizontal slide when track changes while Now Playing overlay is open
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

    if (slideRafRef.current) cancelAnimationFrame(slideRafRef.current);
    lastFrameRef.current = nextFrame;

    const start = performance.now();
    setSlide({ outgoing: prevFrame, incoming: nextFrame, dir, progress: 0 });

    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / SLIDE_DURATION_MS);
      if (p < 1) {
        setSlide((cur) => (cur ? { ...cur, progress: p } : null));
        slideRafRef.current = requestAnimationFrame(tick);
      } else {
        setSlide(null);
        slideRafRef.current = 0;
      }
    };
    slideRafRef.current = requestAnimationFrame(tick);
  }, [currentTrack?.id, nowPlayingOpen, mounted]);

  useEffect(() => {
    return () => {
      if (slideRafRef.current) cancelAnimationFrame(slideRafRef.current);
    };
  }, []);

  if (!mounted) return null;

  const playingPlaylist =
    (playback.currentPlaylistId && playlists.find((p) => p.id === playback.currentPlaylistId)) ||
    activePlaylist;
  const canNavigate = playingPlaylist.trackIds.length > 1;
  const stageW = stageRef.current?.clientWidth || window.innerWidth;
  const spanPx = stageW + SLIDE_GAP_PX;

  const handleCoverWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!canNavigate) return;
    const now = Date.now();
    if (now < wheelCooldownRef.current || Math.abs(e.deltaY) < 12) return;
    wheelCooldownRef.current = now + 450;
    store.stepTrack(e.deltaY > 0 ? 1 : -1);
  };

  const currentFrameData: NowPlayingSlideData = {
    key: currentTrack?.id ?? "__idle__",
    track: currentTrack,
    lyrics,
  };

  const eased = slide ? easeOutCubic(slide.progress) : 1;
  const shiftPx = slide ? eased * spanPx * slide.dir : 0;

  const framesToRender = slide
    ? [
        {
          frame: slide.outgoing,
          isCurrent: false,
          style: { transform: `translate3d(${-shiftPx}px, 0, 0)` } as CSSProperties,
          onWheel: undefined,
        },
        {
          frame: slide.incoming,
          isCurrent: true,
          style: { transform: `translate3d(${slide.dir * spanPx - shiftPx}px, 0, 0)` } as CSSProperties,
          onWheel: handleCoverWheel,
        },
      ]
    : [
        {
          frame: currentFrameData,
          isCurrent: true,
          style: undefined,
          onWheel: handleCoverWheel,
        },
      ];

  return (
    <div
      className={`now-playing-overlay ${visible ? "open" : "closed"}`}
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        setHoverArt(e.clientX - rect.left < rect.width * 0.74);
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

      <div ref={stageRef} className="now-playing-stage">
        {framesToRender.map((item) => (
          <NowPlayingSlidePane
            key={item.frame.key}
            frame={item.frame}
            isCurrent={item.isCurrent}
            lang={lang}
            positionSec={playback.positionSec}
            hasCustomLyrics={!!(item.frame.track && store.customLyrics[item.frame.track.id])}
            style={item.style}
            onSeek={store.seekTo}
            onImportLyrics={(tid) => void store.importLyricsForTrack(tid)}
            onResetLyrics={store.clearCustomLyricsForTrack}
            onContextMenu={onContextMenu}
            onCoverWheel={item.onWheel}
          />
        ))}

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
    </div>
  );
}
