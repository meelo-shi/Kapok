/**
 * @file Resizable library sidebar displaying IME-safe search, pinned Favorites, recursive folder
 * trees, and implicit Singles group, with frameless window dragging on the sidebar header.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { winStartDragging, winToggleMaximize } from "../lib/tauri";
import { formatTrackCount, t } from "../theme/i18n";
import {
  IconClose,
  IconDiscPlaceholder,
  IconEdit,
  IconFolder,
  IconFolderOutline,
  IconHeart,
  IconMusicNote,
  IconPlus,
  IconReplacePlay,
  IconSearch,
  IconSidebarToggle,
  IconSpectrum,
  IconTrash,
} from "../theme/icons";
import type { ContextMenuEntry, FolderGroup, Track } from "../types/player";
import { collectFolderTrackIds, type PlayerStore } from "../state/useStore";

interface FilteredFolderNode {
  folder: FolderGroup;
  allTrackIds: string[];
  directTrackIds: string[];
  subfolders: FilteredFolderNode[];
}

function collectFavoritedFolders(list: FolderGroup[], favSet: Set<string>, out: FolderGroup[]): void {
  for (const f of list) {
    if (favSet.has(f.id)) out.push(f);
    if (f.subfolders) collectFavoritedFolders(f.subfolders, favSet, out);
  }
}

function collectAllFoldersFlat(list: FolderGroup[], out: FolderGroup[] = []): FolderGroup[] {
  for (const f of list) {
    out.push(f);
    if (f.subfolders) collectAllFoldersFlat(f.subfolders, out);
  }
  return out;
}

function onActivateKey(action: () => void) {
  return (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      action();
    }
  };
}

interface SidebarProps {
  store: PlayerStore;
  onContextMenu: (x: number, y: number, entries: ContextMenuEntry[]) => void;
  onEditTrackTags: (track: Track) => void;
  onOpenSpectrogram: (track: Track) => void;
}

export function Sidebar({ store, onContextMenu, onEditTrackTags, onOpenSpectrogram }: SidebarProps) {
  const {
    settings,
    tracks,
    folders,
    singleTrackIds,
    favoriteTrackIds,
    favoriteFolderIds,
    expandedFolderIds,
    favoritesExpanded,
    searchQuery,
    playback,
  } = store;
  const lang = settings.lang;

  const [searchOpen, setSearchOpen] = useState(false);
  const [draftQuery, setDraftQuery] = useState(searchQuery);
  const [isComposing, setIsComposing] = useState(false);
  const [draggingResize, setDraggingResize] = useState(false);
  const [draggingTrack, setDraggingTrack] = useState<{
    track: Track;
    clientX: number;
    clientY: number;
  } | null>(null);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const trackDragCleanupRef = useRef<(() => void) | null>(null);
  const suppressTrackClickRef = useRef(false);

  const allFoldersFlat = useMemo(() => collectAllFoldersFlat(folders), [folders]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      trackDragCleanupRef.current?.();
      trackDragCleanupRef.current = null;
    };
  }, []);

  const query = searchQuery.trim().toLowerCase();
  const hasQuery = query.length > 0;

  const matchTrack = (tr: Track | undefined) => {
    if (!tr) return false;
    if (!hasQuery) return true;
    return (
      tr.title.toLowerCase().includes(query) ||
      tr.artist.toLowerCase().includes(query)
    );
  };

  const filteredFolders = useMemo(() => {
    const filterNode = (folder: FolderGroup): FilteredFolderNode | null => {
      const directTrackIds = folder.trackIds.filter((id) => {
        const tr = tracks[id];
        return !hasQuery ? !!tr : matchTrack(tr);
      });
      const subfolders: FilteredFolderNode[] = [];
      if (folder.subfolders) {
        for (const sub of folder.subfolders) {
          const hit = filterNode(sub);
          if (hit) subfolders.push(hit);
        }
      }
      if (!hasQuery || directTrackIds.length > 0 || subfolders.length > 0) {
        return { folder, allTrackIds: collectFolderTrackIds(folder), directTrackIds, subfolders };
      }
      return null;
    };

    const out: FilteredFolderNode[] = [];
    for (const f of folders) {
      const hit = filterNode(f);
      if (hit) out.push(hit);
    }
    return out;
  }, [folders, tracks, query, hasQuery]);

  const filteredSingles = useMemo(
    () => singleTrackIds.filter((id) => matchTrack(tracks[id])),
    [singleTrackIds, tracks, query, hasQuery],
  );

  const favFolders = useMemo(() => {
    if (hasQuery) return [];
    const favSet = new Set(favoriteFolderIds);
    const out: FolderGroup[] = [];
    collectFavoritedFolders(folders, favSet, out);
    return out;
  }, [folders, favoriteFolderIds, hasQuery]);

  const favTracks = useMemo(
    () => favoriteTrackIds.filter((id) => matchTrack(tracks[id])),
    [favoriteTrackIds, tracks, query, hasQuery],
  );

  const favAllTrackIds = useMemo(() => {
    const set = new Set<string>();
    for (const f of favFolders) {
      for (const id of collectFolderTrackIds(f)) set.add(id);
    }
    for (const id of favTracks) set.add(id);
    return Array.from(set);
  }, [favFolders, favTracks]);

  const hasAnyMusic = folders.length > 0 || singleTrackIds.length > 0;
  if (settings.sidebarCollapsed) return null;

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    resizeCleanupRef.current?.();
    const startX = e.clientX;
    const startW = settings.sidebarWidth;
    setDraggingResize(true);

    const onMove = (ev: PointerEvent) => {
      store.setSidebarWidth(startW + (ev.clientX - startX) / settings.uiScale);
    };
    const cleanup = () => {
      setDraggingResize(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      resizeCleanupRef.current = null;
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const openBlankMenu = (e: React.MouseEvent) => {
    e.preventDefault();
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
    ]);
  };

  const renderTrackActions = (trackId: string) => {
    const isFav = favoriteTrackIds.includes(trackId);
    return (
      <div className="sidebar-row-actions" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={`icon-btn${isFav ? " heart-active" : ""}`}
          style={{ width: 24, height: 24 }}
          title={t(lang, isFav ? "tipUnfav" : "tipFav")}
          onClick={() => store.toggleFavoriteTrack(trackId)}
        >
          <IconHeart size={13} filled={isFav} />
        </button>
        <button
          type="button"
          className="icon-btn"
          style={{ width: 24, height: 24 }}
          title={t(lang, "tipAppend")}
          onClick={() => store.appendToActivePlaylist([trackId])}
        >
          <IconPlus size={13} />
        </button>
      </div>
    );
  };

  const renderAppendAction = (trackIds: string[]) => (
    <div className="sidebar-row-actions" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="icon-btn"
        style={{ width: 24, height: 24 }}
        title={t(lang, "tipAppend")}
        onClick={() => store.appendToActivePlaylist(trackIds)}
      >
        <IconPlus size={13} />
      </button>
    </div>
  );

  const handleTrackPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    tr: Track,
    sourceFolderPath?: string,
  ) => {
    if (e.button !== 0 || (allFoldersFlat.length === 0 && !sourceFolderPath)) return;
    if ((e.target as HTMLElement).closest("button")) return;

    trackDragCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;

    const findFolderAt = (x: number, y: number): string | null => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      const folderRow = el?.closest<HTMLElement>("[data-folder-path]");
      return folderRow?.dataset.folderPath ?? null;
    };

    const isOverSidebarList = (x: number, y: number): boolean => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      return !!el?.closest(".sidebar-list");
    };

    const onMove = (ev: PointerEvent) => {
      if (!active && Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 6) {
        active = true;
        suppressTrackClickRef.current = true;
      }
      if (!active) return;
      const scale = settings.uiScale || 1;
      setDraggingTrack({
        track: tr,
        clientX: ev.clientX / scale,
        clientY: ev.clientY / scale,
      });
      setDropTargetPath(findFolderAt(ev.clientX, ev.clientY));
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      trackDragCleanupRef.current = null;
    };

    const resetSuppressClick = () => {
      window.setTimeout(() => {
        suppressTrackClickRef.current = false;
      }, 0);
    };

    const onUp = (ev: PointerEvent) => {
      cleanup();
      const targetPath = active ? findFolderAt(ev.clientX, ev.clientY) : null;
      const droppedOnSidebarBlank = active && !targetPath && isOverSidebarList(ev.clientX, ev.clientY);
      setDraggingTrack(null);
      setDropTargetPath(null);
      if (active) resetSuppressClick();
      if (active && targetPath && targetPath !== sourceFolderPath) {
        void store.moveTrackToFolder(tr.id, targetPath);
      } else if (droppedOnSidebarBlank && sourceFolderPath) {
        void store.moveTrackOutOfFolder(tr.id, sourceFolderPath);
      }
    };

    const onCancel = () => {
      cleanup();
      if (active) resetSuppressClick();
      setDraggingTrack(null);
      setDropTargetPath(null);
    };

    trackDragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const openTrackMenu = (
    e: React.MouseEvent,
    id: string,
    trailingEntry: ContextMenuEntry,
    sourceFolderPath?: string,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const tr = tracks[id];
    const items: ContextMenuEntry[] = [];
    if (tr) {
      const moveChildren: ContextMenuEntry[] = [];
      if (sourceFolderPath) {
        moveChildren.push({
          id: "move_out",
          label: t(lang, "menuMoveOutOfFolder"),
          onClick: () => void store.moveTrackOutOfFolder(tr.id, sourceFolderPath),
        });
      }
      for (const f of allFoldersFlat) {
        if (sourceFolderPath && f.path === sourceFolderPath) continue;
        moveChildren.push({
          id: `move_${f.id}`,
          label: f.name,
          separatorBefore: moveChildren.length === 1 && !!sourceFolderPath,
          onClick: () => void store.moveTrackToFolder(tr.id, f.path),
        });
      }
      if (moveChildren.length > 0) {
        items.push({
          id: "move-to-folder",
          label: t(lang, "menuMoveToFolder"),
          icon: <IconFolderOutline size={14} />,
          children: moveChildren,
        });
      }
      items.push({
        id: "edit-tags",
        label: t(lang, "menuEditTags"),
        icon: <IconEdit size={14} />,
        onClick: () => onEditTrackTags(tr),
      });
      items.push({
        id: "spectrogram",
        label: t(lang, "menuSpectrogram"),
        icon: <IconSpectrum size={14} />,
        onClick: () => onOpenSpectrogram(tr),
      });
    }
    items.push(trailingEntry);
    onContextMenu(e.clientX, e.clientY, items);
  };

  const renderFolderNode = (node: FilteredFolderNode, depth: number): ReactNode => {
    const { folder, allTrackIds, directTrackIds, subfolders } = node;
    const isExpanded = hasQuery || expandedFolderIds.has(folder.id);
    const isFav = favoriteFolderIds.includes(folder.id);
    const hasActiveTrack = !!playback.currentTrackId && allTrackIds.includes(playback.currentTrackId);
    const hasChildren = subfolders.length > 0 || directTrackIds.length > 0;

    return (
      <div key={folder.id} data-folder-path={folder.path}>
        <div
          className={`sidebar-row folder${depth > 0 ? " subfolder" : ""}${
            hasActiveTrack && !isExpanded ? " active" : ""
          }${dropTargetPath === folder.path ? " drop-target" : ""}`}
          role="button"
          tabIndex={0}
          onClick={() => store.toggleFolderExpanded(folder.id)}
          onKeyDown={onActivateKey(() => store.toggleFolderExpanded(folder.id))}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onContextMenu(e.clientX, e.clientY, [
              {
                id: "replace-play",
                label: t(lang, "tipReplacePlay"),
                icon: <IconReplacePlay size={14} />,
                onClick: () => store.replaceAndPlay(allTrackIds, 0),
              },
              {
                id: "append",
                label: t(lang, "tipAppend"),
                icon: <IconPlus size={14} />,
                onClick: () => store.appendToActivePlaylist(allTrackIds),
              },
              {
                id: "fav",
                label: t(lang, isFav ? "tipUnfav" : "tipFav"),
                icon: <IconHeart size={14} filled={isFav} />,
                onClick: () => store.toggleFavoriteFolder(folder.id),
              },
              {
                id: "remove",
                label: t(lang, "menuRemoveFromLib"),
                danger: true,
                separatorBefore: true,
                icon: <IconTrash size={14} />,
                onClick: () => store.removeFolder(folder.id),
              },
            ]);
          }}
        >
          <div className={`folder-badge${depth > 0 ? " compact" : ""}`}>
            <IconFolder size={depth > 0 ? 14 : 17} />
          </div>
          <div className="sidebar-row-text">
            <span className="sidebar-row-title" style={depth > 0 ? { fontSize: 12.5 } : undefined}>
              {folder.name}
            </span>
            <span className="sidebar-row-sub">{formatTrackCount(lang, allTrackIds.length)}</span>
          </div>
          <div className="sidebar-row-actions" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className={`icon-btn${isFav ? " heart-active" : ""}`}
              style={{ width: 24, height: 24 }}
              title={t(lang, isFav ? "tipUnfav" : "tipFav")}
              onClick={() => store.toggleFavoriteFolder(folder.id)}
            >
              <IconHeart size={13} filled={isFav} />
            </button>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              title={t(lang, "tipReplacePlay")}
              onClick={() => store.replaceAndPlay(allTrackIds, 0)}
            >
              <IconReplacePlay size={13} />
            </button>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              title={t(lang, "tipAppend")}
              onClick={() => store.appendToActivePlaylist(allTrackIds)}
            >
              <IconPlus size={13} />
            </button>
          </div>
        </div>

        {isExpanded && hasChildren && (
          <div className={`sidebar-tree-children${depth > 0 ? " nested" : ""}`}>
            {subfolders.map((sub) => renderFolderNode(sub, depth + 1))}
            {directTrackIds.map((id) => {
              const tr = tracks[id];
              if (!tr) return null;
              const active = playback.currentTrackId === id;
              return (
                <div
                  key={`${folder.id}_${id}`}
                  className={`sidebar-row child${active ? " active" : ""}`}
                  onPointerDown={(e) => handleTrackPointerDown(e, tr, folder.path)}
                  onClick={() => {
                    if (suppressTrackClickRef.current) {
                      suppressTrackClickRef.current = false;
                      return;
                    }
                    store.playTrack(id);
                  }}
                  onContextMenu={(e) =>
                    openTrackMenu(
                      e,
                      id,
                      {
                        id: "remove",
                        label: t(lang, "menuRemoveFromLib"),
                        danger: true,
                        separatorBefore: true,
                        icon: <IconTrash size={14} />,
                        onClick: () => store.removeTrackFromFolder(folder.id, id),
                      },
                      folder.path,
                    )
                  }
                >
                  <div className="sidebar-row-text">
                    <span className="sidebar-row-title child-title">{tr.title}</span>
                    <span className="sidebar-row-sub">{tr.artist}</span>
                  </div>
                  {renderTrackActions(id)}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="sidebar" style={{ width: settings.sidebarWidth }}>
      {/* Top bar: pure search icon + collapse icon (supports frameless window dragging) */}
      <div
        className="sidebar-top"
        onMouseDown={(e) => {
          if (e.button === 0 && !(e.target as HTMLElement).closest("button, input")) {
            void winStartDragging();
          }
        }}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest("button, input")) {
            void winToggleMaximize();
          }
        }}
      >
        {searchOpen ? (
          <div className="search-box">
            <IconSearch size={14} />
            <input
              ref={searchInputRef}
              className="search-input"
              value={draftQuery}
              placeholder={t(lang, "searchPlaceholder")}
              onCompositionStart={() => setIsComposing(true)}
              onCompositionEnd={(e) => {
                setIsComposing(false);
                const val = e.currentTarget.value;
                setDraftQuery(val);
                store.setSearchQuery(val);
              }}
              onChange={(e) => {
                const val = e.currentTarget.value;
                setDraftQuery(val);
                if (!isComposing) store.setSearchQuery(val);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setDraftQuery("");
                  store.setSearchQuery("");
                  setSearchOpen(false);
                }
              }}
            />
            <button
              type="button"
              className="icon-btn"
              style={{ width: 20, height: 20 }}
              onClick={() => {
                setDraftQuery("");
                store.setSearchQuery("");
                setSearchOpen(false);
              }}
            >
              <IconClose size={11} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="icon-btn"
            title={t(lang, "tipSearch")}
            onClick={() => setSearchOpen(true)}
          >
            <IconSearch size={15} />
          </button>
        )}

        <button
          type="button"
          className="icon-btn"
          title={t(lang, "tipCollapse")}
          onClick={() => store.setSidebarCollapsed(true)}
        >
          <IconSidebarToggle size={16} collapsed={false} />
        </button>
      </div>

      {/* Scrollable library list */}
      <div className="sidebar-list scroll-area" onContextMenu={openBlankMenu}>
        {!hasAnyMusic ? (
          <div className="empty-state" style={{ minHeight: 260, padding: "24px 12px" }}>
            <span style={{ fontSize: 12.5 }}>{t(lang, "emptyLibrary")}</span>
            <button type="button" className="empty-btn" onClick={() => void store.importFolders()}>
              <IconFolderOutline size={14} />
              {t(lang, "menuAddFolder")}
            </button>
          </div>
        ) : (
          <>
            {/* Pinned Favorites Collection */}
            {(!hasQuery || favFolders.length > 0 || favTracks.length > 0) && (
              <>
                <div
                  className="sidebar-row folder"
                  role="button"
                  tabIndex={0}
                  onClick={() => store.setFavoritesExpanded(!favoritesExpanded)}
                  onKeyDown={onActivateKey(() => store.setFavoritesExpanded(!favoritesExpanded))}
                >
                  <div className="fav-badge">
                    <IconHeart size={16} filled />
                  </div>
                  <div className="sidebar-row-text">
                    <span className="sidebar-row-title">{t(lang, "favCollection")}</span>
                    <span className="sidebar-row-sub">{formatTrackCount(lang, favAllTrackIds.length)}</span>
                  </div>
                  {favAllTrackIds.length > 0 && (
                    <div className="sidebar-row-actions" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 24, height: 24 }}
                        title={t(lang, "tipReplacePlay")}
                        onClick={() => store.replaceAndPlay(favAllTrackIds, 0)}
                      >
                        <IconReplacePlay size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 24, height: 24 }}
                        title={t(lang, "tipAppend")}
                        onClick={() => store.appendToActivePlaylist(favAllTrackIds)}
                      >
                        <IconPlus size={13} />
                      </button>
                    </div>
                  )}
                </div>

                {(favoritesExpanded || hasQuery) && (favFolders.length > 0 || favTracks.length > 0) && (
                  <div className="sidebar-tree-children">
                    {favFolders.map((ff) => {
                      const fIds = collectFolderTrackIds(ff);
                      return (
                        <div
                          key={`fav_f_${ff.id}`}
                          className="sidebar-row child"
                          onDoubleClick={() => store.replaceAndPlay(fIds, 0)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onContextMenu(e.clientX, e.clientY, [
                              {
                                id: "play",
                                label: t(lang, "tipReplacePlay"),
                                icon: <IconReplacePlay size={14} />,
                                onClick: () => store.replaceAndPlay(fIds, 0),
                              },
                              {
                                id: "append",
                                label: t(lang, "tipAppend"),
                                icon: <IconPlus size={14} />,
                                onClick: () => store.appendToActivePlaylist(fIds),
                              },
                              {
                                id: "unfav",
                                label: t(lang, "tipUnfav"),
                                icon: <IconHeart size={14} />,
                                onClick: () => store.toggleFavoriteFolder(ff.id),
                              },
                            ]);
                          }}
                        >
                          <div className="folder-badge compact">
                            <IconFolder size={14} />
                          </div>
                          <div className="sidebar-row-text">
                            <span className="sidebar-row-title child-title">{ff.name}</span>
                            <span className="sidebar-row-sub">{formatTrackCount(lang, fIds.length)}</span>
                          </div>
                          {renderAppendAction(fIds)}
                        </div>
                      );
                    })}
                    {favTracks.map((id) => {
                      const tr = tracks[id];
                      if (!tr) return null;
                      const active = playback.currentTrackId === id;
                      return (
                        <div
                          key={`fav_t_${id}`}
                          className={`sidebar-row child${active ? " active" : ""}`}
                          onDoubleClick={() => store.replaceAndPlay(favAllTrackIds, favAllTrackIds.indexOf(id))}
                          onContextMenu={(e) =>
                            openTrackMenu(e, id, {
                              id: "unfav",
                              label: t(lang, "tipUnfav"),
                              icon: <IconHeart size={14} />,
                              onClick: () => store.toggleFavoriteTrack(id),
                            })
                          }
                        >
                          <div className="cover-thumb" style={{ width: 26, height: 26, borderRadius: 5 }}>
                            {tr.coverUrl ? <img src={tr.coverUrl} alt="" /> : <IconDiscPlaceholder size={14} />}
                          </div>
                          <div className="sidebar-row-text">
                            <span className="sidebar-row-title child-title">{tr.title}</span>
                            <span className="sidebar-row-sub">{tr.artist}</span>
                          </div>
                          {renderTrackActions(id)}
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="sidebar-sep" />
              </>
            )}

            {/* Recursive Independent Folders (NO auto-expand on play; auto-expand during search) */}
            {filteredFolders.map((node) => renderFolderNode(node, 0))}

            {/* Loose Single Tracks: displayed directly at top level (no group wrapper) */}
            {filteredSingles.length > 0 && (
              <>
                {filteredFolders.length > 0 && <div className="sidebar-sep" />}
                {filteredSingles.map((id) => {
                  const tr = tracks[id];
                  if (!tr) return null;
                  const active = playback.currentTrackId === id;
                  return (
                    <div
                      key={`single_${id}`}
                      className={`sidebar-row single${active ? " active" : ""}`}
                      onPointerDown={(e) => handleTrackPointerDown(e, tr)}
                      onClick={() => {
                        if (suppressTrackClickRef.current) {
                          suppressTrackClickRef.current = false;
                          return;
                        }
                        store.playTrack(id);
                      }}
                      onContextMenu={(e) =>
                        openTrackMenu(e, id, {
                          id: "remove",
                          label: t(lang, "menuRemoveFromLib"),
                          danger: true,
                          separatorBefore: true,
                          icon: <IconTrash size={14} />,
                          onClick: () => store.removeSingleTrack(id),
                        })
                      }
                    >
                      <div className="cover-thumb" style={{ width: 34, height: 34, borderRadius: 7 }}>
                        {tr.coverUrl ? <img src={tr.coverUrl} alt="" /> : <IconDiscPlaceholder size={17} />}
                      </div>
                      <div className="sidebar-row-text">
                        <span className="sidebar-row-title single-title">{tr.title}</span>
                        <span className="sidebar-row-sub">{tr.artist}</span>
                      </div>
                      {renderTrackActions(id)}
                    </div>
                  );
                })}
              </>
            )}

            {hasQuery &&
              filteredFolders.length === 0 &&
              filteredSingles.length === 0 &&
              favFolders.length === 0 &&
              favTracks.length === 0 && (
                <div className="empty-state" style={{ minHeight: 160 }}>
                  <span style={{ fontSize: 12.5 }}>{t(lang, "emptySearch")}</span>
                </div>
              )}
          </>
        )}
      </div>

      {/* Draggable width splitter (200-420px) */}
      <div
        className={`sidebar-resizer${draggingResize ? " dragging" : ""}`}
        onPointerDown={startResize}
      />

      {draggingTrack && (
        <div
          className="drag-ghost-card"
          style={{ left: draggingTrack.clientX, top: draggingTrack.clientY }}
        >
          <div className="cover-thumb" style={{ width: 28, height: 28, borderRadius: 5 }}>
            {draggingTrack.track.coverUrl ? (
              <img src={draggingTrack.track.coverUrl} alt="" draggable={false} />
            ) : (
              <IconDiscPlaceholder size={14} />
            )}
          </div>
          <div className="player-now-text">
            <span className="player-now-title">{draggingTrack.track.title}</span>
            <span className="player-now-artist">{draggingTrack.track.artist}</span>
          </div>
        </div>
      )}
    </aside>
  );
}
