/**
 * @file Main playlist track list with customizable row width/height, dynamic audio tag pills,
 * context menus, and pointer-driven drag-to-reorder with edge auto-scroll and UI-scale support.
 */
import { useEffect, useRef, useState } from "react";
import { buildTrackTags, formatTime } from "../lib/format";
import { t } from "../theme/i18n";
import {
  IconClose,
  IconDiscPlaceholder,
  IconFolderOutline,
  IconHeart,
  IconMusicNote,
  IconTrash,
} from "../theme/icons";
import type { ContextMenuEntry, Track } from "../types/player";
import type { ZeotropeStore } from "../state/useStore";

interface PlaylistViewProps {
  store: ZeotropeStore;
  onContextMenu: (x: number, y: number, entries: ContextMenuEntry[]) => void;
}

interface DragState {
  fromIdx: number;
  insertIdx: number;
  clientX: number;
  clientY: number;
  lineTop: number;
  lineLeft: number;
  lineWidth: number;
  track: Track;
}

export function PlaylistView({ store, onContextMenu }: PlaylistViewProps) {
  const { activePlaylist, tracks, settings, playback, favoriteTrackIds } = store;
  const lang = settings.lang;
  const containerRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const dragCandidateRef = useRef<{ idx: number; startY: number; active: boolean; track: Track } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextClickRef = useRef(false);
  const autoScrollRef = useRef<number | null>(null);
  const autoDirRef = useRef(0);

  const [drag, setDrag] = useState<DragState | null>(null);

  rowRefs.current.length = activePlaylist.trackIds.length;

  const coverSize = settings.rowHeight === "short" ? 38 : settings.rowHeight === "tall" ? 62 : 50;
  const coverRadius = settings.rowHeight === "short" ? 5 : settings.rowHeight === "tall" ? 8 : 7;

  const stopAutoScroll = () => {
    autoDirRef.current = 0;
    if (autoScrollRef.current) {
      window.clearInterval(autoScrollRef.current);
      autoScrollRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopAutoScroll();
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const computeInsertPos = (clientY: number) => {
    const len = activePlaylist.trackIds.length;
    if (len === 0) return { insertIdx: 0, lineTop: 0, lineLeft: 0, lineWidth: 0 };
    const scale = settings.uiScale || 1;
    let insertIdx = len;
    let lineTop = 0;
    let lineLeft = 0;
    let lineWidth = 0;

    for (let i = 0; i < len; i++) {
      const el = rowRefs.current[i];
      if (!el) continue;
      const r = el.getBoundingClientRect();
      // Convert viewport coordinates into .app-scale-root's unscaled CSS coordinate space
      lineLeft = (r.left + 8) / scale;
      lineWidth = (r.width - 16) / scale;
      const mid = r.top + r.height / 2;
      if (clientY < mid) {
        insertIdx = i;
        lineTop = r.top / scale;
        return { insertIdx, lineTop, lineLeft, lineWidth };
      }
      lineTop = r.bottom / scale;
    }
    return { insertIdx, lineTop, lineLeft, lineWidth };
  };

  const handleRowPointerDown = (e: React.PointerEvent<HTMLDivElement>, idx: number, tr: Track) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return;
    dragCleanupRef.current?.();
    suppressNextClickRef.current = false;
    dragCandidateRef.current = { idx, startY: e.clientY, active: false, track: tr };
    const scale = settings.uiScale || 1;
    let lastClientX = e.clientX;
    let lastClientY = e.clientY;

    const updateDragOverlay = () => {
      const cand = dragCandidateRef.current;
      if (!cand?.active) return;
      const { insertIdx, lineTop, lineLeft, lineWidth } = computeInsertPos(lastClientY);
      setDrag({
        fromIdx: cand.idx,
        insertIdx,
        clientX: lastClientX / scale,
        clientY: lastClientY / scale,
        lineTop,
        lineLeft,
        lineWidth,
        track: cand.track,
      });
    };

    const onMove = (ev: PointerEvent) => {
      const cand = dragCandidateRef.current;
      if (!cand) return;
      lastClientX = ev.clientX;
      lastClientY = ev.clientY;
      if (!cand.active && Math.abs(ev.clientY - cand.startY) >= 5) {
        cand.active = true;
        suppressNextClickRef.current = true;
      }
      if (!cand.active) return;

      updateDragOverlay();

      const box = containerRef.current?.getBoundingClientRect();
      if (box) {
        const edge = 44;
        if (ev.clientY < box.top + edge) autoDirRef.current = -1;
        else if (ev.clientY > box.bottom - edge) autoDirRef.current = 1;
        else autoDirRef.current = 0;

        if (autoDirRef.current !== 0 && !autoScrollRef.current) {
          autoScrollRef.current = window.setInterval(() => {
            if (containerRef.current && autoDirRef.current !== 0) {
              containerRef.current.scrollTop += autoDirRef.current * 8;
              updateDragOverlay();
            }
          }, 16);
        } else if (autoDirRef.current === 0) {
          stopAutoScroll();
        }
      }
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      dragCleanupRef.current = null;
      stopAutoScroll();
    };

    const onUp = (ev: PointerEvent) => {
      cleanup();
      const cand = dragCandidateRef.current;
      dragCandidateRef.current = null;
      if (cand?.active) {
        const { insertIdx } = computeInsertPos(ev.clientY);
        store.reorderActivePlaylist(cand.idx, insertIdx);
      }
      setDrag(null);
    };

    const onCancel = () => {
      cleanup();
      dragCandidateRef.current = null;
      setDrag(null);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const openBlankMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const dupCount = activePlaylist.trackIds.length - new Set(activePlaylist.trackIds).size;
    onContextMenu(e.clientX, e.clientY, [
      {
        id: "add-folder",
        label: t(lang, "menuAddFolder"),
        icon: <IconFolderOutline size={15} />,
        onClick: () => void store.importFolders(),
      },
      {
        id: "add-files",
        label: t(lang, "menuAddFiles"),
        icon: <IconMusicNote size={15} />,
        onClick: () => void store.importFiles(),
      },
      {
        id: "dedupe",
        label: dupCount > 0 ? `${t(lang, "plDedupe")} (${dupCount})` : t(lang, "plDedupe"),
        disabled: dupCount === 0,
        separatorBefore: true,
        onClick: () => store.dedupePlaylist(activePlaylist.id),
      },
    ]);
  };

  return (
    <div
      ref={containerRef}
      className="playlist-container scroll-area"
      onContextMenu={openBlankMenu}
    >
      {activePlaylist.trackIds.length === 0 ? (
        <div className="empty-state" style={{ height: "100%" }}>
          <span>{t(lang, "emptyPlaylist")}</span>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button type="button" className="empty-btn" onClick={() => void store.importFolders()}>
              <IconFolderOutline size={14} />
              {t(lang, "menuAddFolder")}
            </button>
            <button type="button" className="empty-btn" onClick={() => void store.importFiles()}>
              <IconMusicNote size={14} />
              {t(lang, "menuAddFiles")}
            </button>
          </div>
        </div>
      ) : (
        <div className={`playlist-inner width-${settings.rowWidth}`}>
          {activePlaylist.trackIds.map((id, idx) => {
            const tr = tracks[id];
            if (!tr) return null;
            const isPlaying =
              playback.currentPlaylistId === activePlaylist.id &&
              playback.currentPlaylistIndex !== null
                ? playback.currentPlaylistIndex === idx
                : false;
            const isFav = favoriteTrackIds.includes(id);
            const pills = buildTrackTags(tr, settings.enabledTags, lang);
            return (
              <div
                key={`${activePlaylist.id}_${id}_${idx}`}
                ref={(el) => {
                  rowRefs.current[idx] = el;
                }}
                className={`track-row height-${settings.rowHeight}${isPlaying ? " playing" : ""}${
                  drag?.fromIdx === idx ? " dragging-source" : ""
                }`}
                onPointerDown={(e) => handleRowPointerDown(e, idx, tr)}
                onClick={() => {
                  if (suppressNextClickRef.current) {
                    suppressNextClickRef.current = false;
                    return;
                  }
                  if (!drag) store.playTrack(id, { playlistId: activePlaylist.id, index: idx });
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onContextMenu(e.clientX, e.clientY, [
                    {
                      id: "play",
                      label: t(lang, "menuPlayNow"),
                      onClick: () => store.playTrack(id, { playlistId: activePlaylist.id, index: idx }),
                    },
                    {
                      id: "zoetrope",
                      label: t(lang, "menuOpenZoetrope"),
                      onClick: () => {
                        if (!isPlaying) store.playTrack(id, { playlistId: activePlaylist.id, index: idx });
                        store.setZoetropeOpen(true);
                      },
                    },
                    {
                      id: "fav",
                      label: t(lang, isFav ? "tipUnfav" : "tipFav"),
                      icon: <IconHeart size={14} filled={isFav} />,
                      onClick: () => store.toggleFavoriteTrack(id),
                    },
                    {
                      id: "remove",
                      label: t(lang, "menuRemoveFromLib"),
                      danger: true,
                      separatorBefore: true,
                      icon: <IconTrash size={14} />,
                      onClick: () => store.removeFromActivePlaylist(idx),
                    },
                  ]);
                }}
              >
                {/* Left actions: [×] [♥] before cover */}
                <div className="track-actions-left">
                  <button
                    type="button"
                    className="track-action-btn remove"
                    title={t(lang, "tipRemove")}
                    onClick={(e) => {
                      e.stopPropagation();
                      store.removeFromActivePlaylist(idx);
                    }}
                  >
                    <IconClose size={11} />
                  </button>
                  <button
                    type="button"
                    className={`track-action-btn heart${isFav ? " visible-fav" : ""}`}
                    title={t(lang, isFav ? "tipUnfav" : "tipFav")}
                    onClick={(e) => {
                      e.stopPropagation();
                      store.toggleFavoriteTrack(id);
                    }}
                  >
                    <IconHeart size={13} filled={isFav} />
                  </button>
                </div>

                {/* Cover */}
                <div
                  className="cover-thumb"
                  style={{ width: coverSize, height: coverSize, borderRadius: coverRadius }}
                  onClick={(e) => {
                    if (isPlaying) {
                      e.stopPropagation();
                      store.setZoetropeOpen(true);
                    }
                  }}
                >
                  {tr.coverUrl ? (
                    <img src={tr.coverUrl} alt="" />
                  ) : (
                    <IconDiscPlaceholder size={Math.round(coverSize * 0.45)} />
                  )}
                </div>

                {/* Title & Artist */}
                <div className="track-meta">
                  <span className="track-title">{tr.title}</span>
                  <span className="track-artist">{tr.artist}</span>
                </div>

                {/* Album */}
                <span className="track-album">{tr.album}</span>

                {/* Dynamic Track Tag Pills */}
                {pills.length > 0 && (
                  <div className="track-tags">
                    {pills.map((label, pIdx) => (
                      <span key={`${pIdx}_${label}`} className="tag-pill">
                        {label}
                      </span>
                    ))}
                  </div>
                )}

                {/* Duration (always stays visible on hover) */}
                <span className="track-duration">{formatTime(tr.durationSec)}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* Drag insertion orange line + dot + floating card */}
      {drag && (
        <>
          <div
            className="drag-insert-line"
            style={{ top: drag.lineTop, left: drag.lineLeft, width: drag.lineWidth }}
          />
          <div
            className="drag-ghost-card"
            style={{ left: drag.clientX, top: drag.clientY }}
          >
            <div className="cover-thumb" style={{ width: 32, height: 32, borderRadius: 5 }}>
              {drag.track.coverUrl ? (
                <img src={drag.track.coverUrl} alt="" />
              ) : (
                <IconDiscPlaceholder size={16} />
              )}
            </div>
            <div className="player-now-text">
              <span className="player-now-title">{drag.track.title}</span>
              <span className="player-now-artist">{drag.track.artist}</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
