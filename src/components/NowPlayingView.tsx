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
  outgoing: NowPlayingSlideData;
  incoming: NowPlayingSlideData;
  dir: 1 | -1;
  progress: number; // 0 -> 1
}

const SLIDE_DURATION_MS = 680;
const CLOSE_UNMOUNT_MS = 260;

function easeOutQuart(p: number): number {
  const c = Math.max(0, Math.min(1, p));
  return 1 - Math.pow(1 - c, 4);
}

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
    const targetTop = lineEl.offsetTop - container.clientHeight * 0.36;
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

  const eased = slide ? easeOutQuart(slide.progress) : 1;
  const incomingPct = slide ? (1 - eased) * 100 * slide.dir : 0;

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

      <div className="now-playing-stage now-playing-split">
        {/* Left ~74%: Cover frame with in-frame book-page slide-over */}
        <div ref={stageRef} className="now-playing-art-pane" onWheel={handleCoverWheel}>
          <div className="now-playing-cover-frame">
            {slide ? (
              <>
                <div
                  key={`out_${slide.outgoing.key}`}
                  className="now-playing-cover-layer"
                  style={{
                    zIndex: 1,
                    opacity: 1 - eased * 0.35,
                  }}
                >
                  {slide.outgoing.track?.coverUrl ? (
                    <img src={slide.outgoing.track.coverUrl} alt={slide.outgoing.track.title} />
                  ) : (
                    <IconDiscPlaceholder size={112} />
                  )}
                </div>
                <div
                  key={`in_${slide.incoming.key}`}
                  className="now-playing-cover-layer incoming"
                  style={{
                    zIndex: 2,
                    transform: `translate3d(${incomingPct}%, 0, 0)`,
                  }}
                >
                  {slide.incoming.track?.coverUrl ? (
                    <img src={slide.incoming.track.coverUrl} alt={slide.incoming.track.title} />
                  ) : (
                    <IconDiscPlaceholder size={112} />
                  )}
                </div>
              </>
            ) : (
              <div className="now-playing-cover-layer" style={{ zIndex: 1 }}>
                {currentFrameData.track?.coverUrl ? (
                  <img src={currentFrameData.track.coverUrl} alt={currentFrameData.track.title} />
                ) : (
                  <IconDiscPlaceholder size={112} />
                )}
              </div>
            )}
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

        {/* Right ~26%: Stationary lyrics pane (updates content directly without sliding) */}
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
