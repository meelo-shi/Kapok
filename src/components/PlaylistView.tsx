/**
 * @file Main playlist view supporting both detailed row list mode (customizable width/height,
 * dynamic audio tag pills) and minimalist gallery appreciation mode (large cover art with
 * left-aligned title & artist/composer only), plus pointer-driven drag-to-reorder.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { buildTrackTags, formatTime } from "../lib/format";
import { backend } from "../lib/tauri";
import { t } from "../theme/i18n";
import {
  IconArrowDown,
  IconArrowUp,
  IconClose,
  IconDiscPlaceholder,
  IconEdit,
  IconFolderOutline,
  IconHeart,
  IconMusicNote,
  IconPlus,
  IconTrash,
} from "../theme/icons";
import type { ContextMenuEntry, Track } from "../types/player";
import { flattenCollections, type PlayerStore } from "../state/useStore";

interface PlaylistViewProps {
  store: PlayerStore;
  ctxMenuOpen: boolean;
  onContextMenu: (x: number, y: number, entries: ContextMenuEntry[]) => void;
  onEditTrackTags: (track: Track) => void;
}

interface DragState {
  fromIdx: number;
  insertIdx: number;
  clientX: number;
  clientY: number;
  lineTop: number;
  lineLeft: number;
  lineWidth: number;
  lineHeight: number;
  vertical: boolean;
  track: Track;
}

export function PlaylistView({ store, ctxMenuOpen, onContextMenu, onEditTrackTags }: PlaylistViewProps) {
  const { activePlaylist, playlists, tracks, settings, playback, favoriteTrackIds } = store;
  const lang = settings.lang;
  const isGallery = settings.playlistViewMode === "gallery";
  const containerRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const dragCandidateRef = useRef<{
    idx: number;
    startX: number;
    startY: number;
    active: boolean;
    track: Track;
  } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextClickRef = useRef(false);
  const autoScrollRef = useRef<number | null>(null);
  const autoDirRef = useRef(0);
  const locateRafRef = useRef<number>(0);

  const [drag, setDrag] = useState<DragState | null>(null);
  const [ctxIdx, setCtxIdx] = useState<number | null>(null);
  const [locateDir, setLocateDir] = useState<"up" | "down" | null>(null);

  useEffect(() => {
    if (!ctxMenuOpen) setCtxIdx(null);
  }, [ctxMenuOpen]);

  rowRefs.current.length = activePlaylist.trackIds.length;

  const playingIdx =
    playback.currentPlaylistId === activePlaylist.id &&
    playback.currentPlaylistIndex !== null &&
    playback.currentPlaylistIndex < activePlaylist.trackIds.length
      ? playback.currentPlaylistIndex
      : null;

  const updateLocateDir = useCallback(() => {
    const container = containerRef.current;
    if (!container || playingIdx === null) {
      setLocateDir(null);
      return;
    }
    const row = rowRefs.current[playingIdx];
    if (!row) {
      setLocateDir(null);
      return;
    }
    const box = container.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    if (rect.bottom < box.top + 8) setLocateDir("up");
    else if (rect.top > box.bottom - 8) setLocateDir("down");
    else setLocateDir(null);
  }, [playingIdx]);

  useEffect(() => {
    updateLocateDir();
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => updateLocateDir());
    ro.observe(container);
    return () => {
      ro.disconnect();
      if (locateRafRef.current) {
        cancelAnimationFrame(locateRafRef.current);
        locateRafRef.current = 0;
      }
    };
  }, [
    updateLocateDir,
    activePlaylist.id,
    activePlaylist.trackIds.length,
    settings.playlistViewMode,
    settings.rowHeight,
    settings.rowWidth,
  ]);

  const scrollToPlaying = () => {
    if (playingIdx === null) return;
    const row = rowRefs.current[playingIdx];
    row?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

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

  const computeInsertPos = (clientX: number, clientY: number) => {
    const len = activePlaylist.trackIds.length;
    if (len === 0) {
      return { insertIdx: 0, lineTop: 0, lineLeft: 0, lineWidth: 0, lineHeight: 0, vertical: isGallery };
    }
    const scale = settings.uiScale || 1;

    if (isGallery) {
      // 2D grid hit-test: match card row by vertical distance, then left/right half by clientX
      let bestIdx = len - 1;
      let bestRect: DOMRect | null = null;
      let bestDist = Infinity;

      for (let i = 0; i < len; i++) {
        const el = rowRefs.current[i];
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const dy = clientY >= r.top && clientY <= r.bottom ? 0 : Math.abs(clientY - cy);
        const dx = Math.abs(clientX - cx);
        const score = dy * 4 + dx;
        if (score < bestDist) {
          bestDist = score;
          bestIdx = i;
          bestRect = r;
        }
      }

      if (!bestRect) {
        return { insertIdx: len, lineTop: 0, lineLeft: 0, lineWidth: 0, lineHeight: 0, vertical: true };
      }
      const after = clientX > bestRect.left + bestRect.width / 2;
      const insertIdx = after ? bestIdx + 1 : bestIdx;
      let edgeX = after ? bestRect.right + 6 : bestRect.left - 6;
      if (after && bestIdx + 1 < len) {
        const nextRect = rowRefs.current[bestIdx + 1]?.getBoundingClientRect();
        if (nextRect && Math.abs(nextRect.top - bestRect.top) < bestRect.height * 0.5) {
          edgeX = (bestRect.right + nextRect.left) / 2 - 1;
        }
      } else if (!after && bestIdx - 1 >= 0) {
        const prevRect = rowRefs.current[bestIdx - 1]?.getBoundingClientRect();
        if (prevRect && Math.abs(prevRect.top - bestRect.top) < bestRect.height * 0.5) {
          edgeX = (prevRect.right + bestRect.left) / 2 - 1;
        }
      }
      return {
        insertIdx,
        lineTop: (bestRect.top + 8) / scale,
        lineLeft: edgeX / scale,
        lineWidth: 2,
        lineHeight: Math.max(24, (bestRect.height - 16) / scale),
        vertical: true,
      };
    }

    let insertIdx = len;
    let lineTop = 0;
    let lineLeft = 0;
    let lineWidth = 0;

    for (let i = 0; i < len; i++) {
      const el = rowRefs.current[i];
      if (!el) continue;
      const r = el.getBoundingClientRect();
      lineLeft = (r.left + 8) / scale;
      lineWidth = (r.width - 16) / scale;
      const mid = r.top + r.height / 2;
      if (clientY < mid) {
        insertIdx = i;
        lineTop = r.top / scale;
        return { insertIdx, lineTop, lineLeft, lineWidth, lineHeight: 2, vertical: false };
      }
      lineTop = r.bottom / scale;
    }
    return { insertIdx, lineTop, lineLeft, lineWidth, lineHeight: 2, vertical: false };
  };

  const handleRowPointerDown = (e: React.PointerEvent<HTMLDivElement>, idx: number, tr: Track) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return;
    dragCleanupRef.current?.();
    suppressNextClickRef.current = false;
    dragCandidateRef.current = { idx, startX: e.clientX, startY: e.clientY, active: false, track: tr };
    const scale = settings.uiScale || 1;
    let lastClientX = e.clientX;
    let lastClientY = e.clientY;

    const updateDragOverlay = () => {
      const cand = dragCandidateRef.current;
      if (!cand?.active) return;
      const pos = computeInsertPos(lastClientX, lastClientY);
      setDrag({
        fromIdx: cand.idx,
        insertIdx: pos.insertIdx,
        clientX: lastClientX / scale,
        clientY: lastClientY / scale,
        lineTop: pos.lineTop,
        lineLeft: pos.lineLeft,
        lineWidth: pos.lineWidth,
        lineHeight: pos.lineHeight,
        vertical: pos.vertical,
        track: cand.track,
      });
    };

    const onMove = (ev: PointerEvent) => {
      const cand = dragCandidateRef.current;
      if (!cand) return;
      lastClientX = ev.clientX;
      lastClientY = ev.clientY;
      const dist = Math.hypot(ev.clientX - cand.startX, ev.clientY - cand.startY);
      if (!cand.active && dist >= 6) {
        cand.active = true;
        suppressNextClickRef.current = true;
        document.body.style.cursor = "grabbing";
      }
      if (!cand.active) return;

      const elUnder = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const extTarget = elUnder?.closest(
        "[data-collection-id], [data-tag-name], [data-playlist-id], [data-drop-fav]",
      ) as HTMLElement | null;
      const isSamePlaylist =
        extTarget?.hasAttribute("data-playlist-id") &&
        extTarget.getAttribute("data-playlist-id") === activePlaylist.id;
      const validExt = extTarget && !isSamePlaylist ? extTarget : null;
      document.querySelectorAll("[data-drop-hot]").forEach((el) => {
        if (el !== validExt) el.removeAttribute("data-drop-hot");
      });
      if (validExt && !validExt.hasAttribute("data-drop-hot")) {
        validExt.setAttribute("data-drop-hot", "1");
      }

      updateDragOverlay();
      if (validExt) {
        setDrag((prev) => (prev ? { ...prev, insertIdx: -1 } : prev));
      }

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
      document.body.style.cursor = "";
      document.querySelectorAll("[data-drop-hot]").forEach((el) => el.removeAttribute("data-drop-hot"));
      stopAutoScroll();
    };

    const resetSuppressClick = () => {
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 0);
    };

    const onUp = (ev: PointerEvent) => {
      cleanup();
      const cand = dragCandidateRef.current;
      dragCandidateRef.current = null;
      if (cand?.active) {
        resetSuppressClick();
        const elUnder = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
        const extTarget = elUnder?.closest(
          "[data-collection-id], [data-tag-name], [data-playlist-id], [data-drop-fav]",
        ) as HTMLElement | null;
        const colId = extTarget?.getAttribute("data-collection-id");
        const tagName = extTarget?.getAttribute("data-tag-name");
        const plId = extTarget?.getAttribute("data-playlist-id");
        const isFavTarget = extTarget?.hasAttribute("data-drop-fav");
        if (colId) {
          store.addTracksToCollection(colId, [cand.track.id]);
        } else if (tagName) {
          store.addTrackTag(cand.track.id, tagName);
        } else if (plId && plId !== activePlaylist.id) {
          store.appendToPlaylist(plId, [cand.track.id]);
        } else if (isFavTarget) {
          if (!favoriteTrackIds.includes(cand.track.id)) store.toggleFavoriteTrack(cand.track.id);
        } else {
          const { insertIdx } = computeInsertPos(ev.clientX, ev.clientY);
          store.reorderActivePlaylist(cand.idx, insertIdx);
        }
      }
      setDrag(null);
    };

    const onCancel = () => {
      cleanup();
      if (dragCandidateRef.current?.active) resetSuppressClick();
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
      {
        id: "clear",
        label: t(lang, "plClear"),
        danger: true,
        disabled: activePlaylist.trackIds.length === 0,
        separatorBefore: true,
        icon: <IconTrash size={14} />,
        onClick: () => store.clearPlaylist(activePlaylist.id),
      },
    ]);
  };

  const openTrackMenu = (e: React.MouseEvent, tr: Track, idx: number) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxIdx(idx);
    const otherPlaylists = playlists.filter((p) => p.id !== activePlaylist.id);
    const items: ContextMenuEntry[] = [];
    if (otherPlaylists.length > 0) {
      items.push({
        id: "add-to-playlist",
        label: t(lang, "menuAddToOtherPlaylist"),
        icon: <IconPlus size={14} />,
        children: otherPlaylists.map((pl) => ({
          id: `add_pl_${pl.id}`,
          label: pl.name,
          onClick: () => store.appendToPlaylist(pl.id, [tr.id]),
        })),
      });
    }
    const flatCols = flattenCollections(store.collections);
    if (flatCols.length > 0) {
      items.push({
        id: "add-to-col",
        label: t(lang, "menuAddToCollection"),
        icon: <IconFolderOutline size={14} />,
        children: flatCols.map((col) => ({
          id: `add_col_${col.id}`,
          label: col.label,
          onClick: () => store.addTracksToCollection(col.id, [tr.id]),
        })),
      });
    }
    items.push({
      id: "edit-tags",
      label: t(lang, "menuEditTags"),
      icon: <IconEdit size={14} />,
      separatorBefore: items.length > 0,
      onClick: () => onEditTrackTags(tr),
    });
    items.push({
      id: "reveal",
      label: t(lang, "menuRevealInFolder"),
      icon: <IconFolderOutline size={14} />,
      onClick: () => void backend.revealInFileManager(tr.path),
    });
    items.push({
      id: "delete-file",
      label: t(lang, "menuDeleteFile"),
      icon: <IconTrash size={14} />,
      danger: true,
      separatorBefore: true,
      onClick: () => void store.deleteTrackFromDisk(tr.id),
    });
    onContextMenu(e.clientX, e.clientY, items);
  };

  return (
    <div className="playlist-stage">
      <div
        ref={containerRef}
        className="playlist-container scroll-area"
        onContextMenu={openBlankMenu}
        onScroll={() => {
          if (locateRafRef.current) return;
          locateRafRef.current = requestAnimationFrame(() => {
            locateRafRef.current = 0;
            updateLocateDir();
          });
        }}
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
      ) : isGallery ? (
        <div className={`playlist-gallery width-${settings.rowWidth} height-${settings.rowHeight}`}>
          {activePlaylist.trackIds.map((id, idx) => {
            const tr = tracks[id];
            if (!tr) return null;
            const isPlaying =
              playback.currentPlaylistId === activePlaylist.id &&
              playback.currentPlaylistIndex !== null
                ? playback.currentPlaylistIndex === idx
                : false;
            const isFav = favoriteTrackIds.includes(id);
            return (
              <div
                key={`${activePlaylist.id}_${id}_${idx}`}
                ref={(el) => {
                  rowRefs.current[idx] = el;
                }}
                className={`gallery-card${isPlaying ? " playing" : ""}${
                  ctxIdx === idx ? " ctx-target" : ""
                }${drag?.fromIdx === idx ? " dragging-source" : ""}`}
                onPointerDown={(e) => handleRowPointerDown(e, idx, tr)}
                onClick={() => {
                  if (suppressNextClickRef.current) {
                    suppressNextClickRef.current = false;
                    return;
                  }
                  if (!drag) {
                    if (isPlaying) {
                      store.setNowPlayingOpen(true);
                    } else {
                      store.playTrack(id, { playlistId: activePlaylist.id, index: idx });
                    }
                  }
                }}
                onContextMenu={(e) => openTrackMenu(e, tr, idx)}
              >
                <div
                  className="gallery-art-wrap"
                  onClick={(e) => {
                    if (!suppressNextClickRef.current && isPlaying && !drag) {
                      e.stopPropagation();
                      store.setNowPlayingOpen(true);
                    }
                  }}
                >
                  {tr.coverUrl ? (
                    <img src={tr.coverUrl} alt={tr.title} draggable={false} />
                  ) : (
                    <IconDiscPlaceholder size={48} />
                  )}

                  <button
                    type="button"
                    className="gallery-corner-btn remove"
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
                    className={`gallery-corner-btn heart${isFav ? " visible-fav" : ""}`}
                    title={t(lang, isFav ? "tipUnfav" : "tipFav")}
                    onClick={(e) => {
                      e.stopPropagation();
                      store.toggleFavoriteTrack(id);
                    }}
                  >
                    <IconHeart size={13} filled={isFav} />
                  </button>
                </div>

                <div className="gallery-caption">
                  <span className="gallery-title">{tr.title}</span>
                  <span className="gallery-artist">{tr.artist}</span>
                </div>
              </div>
            );
          })}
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
                  ctxIdx === idx ? " ctx-target" : ""
                }${drag?.fromIdx === idx ? " dragging-source" : ""}`}
                onPointerDown={(e) => handleRowPointerDown(e, idx, tr)}
                onClick={() => {
                  if (suppressNextClickRef.current) {
                    suppressNextClickRef.current = false;
                    return;
                  }
                  if (!drag) {
                    if (isPlaying) {
                      store.setNowPlayingOpen(true);
                    } else {
                      store.playTrack(id, { playlistId: activePlaylist.id, index: idx });
                    }
                  }
                }}
                onContextMenu={(e) => openTrackMenu(e, tr, idx)}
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
                    if (!suppressNextClickRef.current && isPlaying && !drag) {
                      e.stopPropagation();
                      store.setNowPlayingOpen(true);
                    }
                  }}
                >
                  {tr.coverUrl ? (
                    <img src={tr.coverUrl} alt="" draggable={false} />
                  ) : (
                    <IconDiscPlaceholder size={Math.round(coverSize * 0.45)} />
                  )}
                </div>

                {/* Title & Artist */}
                <div className="track-meta">
                  <span className="track-title">{tr.title}</span>
                  <span className="track-artist">{tr.artist}</span>
                </div>

                {/* User-defined Track Tags (left side, in insertion order) */}
                {settings.showCustomTags && (store.trackTags[id]?.length ?? 0) > 0 && (
                  <div className="track-custom-tags">
                    {store.trackTags[id].map((tg) => (
                      <span key={tg} className="track-custom-tag-pill">
                        {tg}
                      </span>
                    ))}
                  </div>
                )}

                {/* Track Properties (right side: Album + Audio Info Pills) */}
                <span className="track-album">{tr.album}</span>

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

      {/* Drag insertion indicator + floating card */}
      {drag && (
        <>
          {drag.insertIdx >= 0 && (
            <div
              className={`drag-insert-line${drag.vertical ? " vertical" : ""}`}
              style={
                drag.vertical
                  ? { top: drag.lineTop, left: drag.lineLeft, height: drag.lineHeight }
                  : { top: drag.lineTop, left: drag.lineLeft, width: drag.lineWidth }
              }
            />
          )}
          <div
            className="drag-ghost-card"
            style={{ left: drag.clientX, top: drag.clientY }}
          >
            <div className="cover-thumb" style={{ width: 32, height: 32, borderRadius: 5 }}>
              {drag.track.coverUrl ? (
                <img src={drag.track.coverUrl} alt="" draggable={false} />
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

      {/* Auto-hidden locate button: only appears in long playlists when playing track scrolls off-screen */}
      {locateDir && !drag && (
        <button
          type="button"
          className="locate-playing-btn"
          title={t(lang, "tipLocatePlaying")}
          aria-label={t(lang, "tipLocatePlaying")}
          onClick={scrollToPlaying}
        >
          {locateDir === "up" ? <IconArrowUp size={15} /> : <IconArrowDown size={15} />}
        </button>
      )}
    </div>
  );
}
