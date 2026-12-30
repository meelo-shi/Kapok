/**
 * @file Raindrop-inspired resizable library sidebar with IME-safe search, Favorites, All Tracks,
 * virtual Collections, and flat draggable #Tag filters (up to 5 tags per track).
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { backend, winStartDragging, winToggleMaximize } from "../lib/tauri";
import { formatTrackCount, t } from "../theme/i18n";
import {
  IconClose,
  IconDiscPlaceholder,
  IconEdit,
  IconFolderOutline,
  IconHeart,
  IconImage,
  IconMusicNote,
  IconPlus,
  IconReplacePlay,
  IconSearch,
  IconSidebarToggle,
  IconTag,
  IconTrash,
} from "../theme/icons";
import type { Collection, ContextMenuEntry, Track } from "../types/player";
import {
  collectFolderTrackIds,
  flattenCollections,
  MAX_COLLECTION_DEPTH,
  type PlayerStore,
} from "../state/useStore";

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
  ctxMenuOpen: boolean;
  onContextMenu: (x: number, y: number, entries: ContextMenuEntry[]) => void;
  onEditTrackTags: (track: Track) => void;
}

export function Sidebar({ store, ctxMenuOpen, onContextMenu, onEditTrackTags }: SidebarProps) {
  const {
    settings,
    tracks,
    folders,
    singleTrackIds,
    favoriteTrackIds,
    favoritesExpanded,
    searchQuery,
    playback,
    trackTags,
    tagOrder,
    collections,
  } = store;
  const lang = settings.lang;

  const [searchOpen, setSearchOpen] = useState(false);
  const [draftQuery, setDraftQuery] = useState(searchQuery);
  const [isComposing, setIsComposing] = useState(false);
  const [draggingResize, setDraggingResize] = useState(false);
  const [allExpanded, setAllExpanded] = useState(false);
  const [expandedCollections, setExpandedCollections] = useState<Set<string>>(() => new Set());
  const [expandedTags, setExpandedTags] = useState<Set<string>>(() => new Set());
  const [creatingCollectionParentId, setCreatingCollectionParentId] = useState<string | null | undefined>(undefined);
  const [renamingCollectionId, setRenamingCollectionId] = useState<string | null>(null);
  const [colDraft, setColDraft] = useState("");
  const [creatingTag, setCreatingTag] = useState(false);
  const [renamingTag, setRenamingTag] = useState<string | null>(null);
  const [renameTagDraft, setRenameTagDraft] = useState("");
  const renameTagInputRef = useRef<HTMLInputElement>(null);
  const [ctxTargetKey, setCtxTargetKey] = useState<string | null>(null);
  useEffect(() => {
    if (!ctxMenuOpen) setCtxTargetKey(null);
  }, [ctxMenuOpen]);
  useEffect(() => {
    if (renamingTag) {
      window.setTimeout(() => {
        renameTagInputRef.current?.focus();
        renameTagInputRef.current?.select();
      }, 0);
    }
  }, [renamingTag]);
  const [newTagDraft, setNewTagDraft] = useState("");
  const newTagInputRef = useRef<HTMLInputElement>(null);
  const [tagDrag, setTagDrag] = useState<{
    fromIdx: number;
    insertIdx: number;
    tag: string;
    x: number;
    y: number;
    lineTop: number;
  } | null>(null);
  const [trackDrag, setTrackDrag] = useState<{
    track: Track;
    x: number;
    y: number;
    hoverColId: string | null;
  } | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const colInputRef = useRef<HTMLInputElement>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const tagDragCleanupRef = useRef<(() => void) | null>(null);
  const trackDragCleanupRef = useRef<(() => void) | null>(null);
  const tagRowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const suppressTagClickRef = useRef(false);
  const colCreateCommittedRef = useRef(false);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    const onFocusSearch = () => {
      setSearchOpen(true);
      window.setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 20);
    };
    window.addEventListener("kapok://focus-search", onFocusSearch);
    return () => window.removeEventListener("kapok://focus-search", onFocusSearch);
  }, []);

  useEffect(() => {
    if (creatingCollectionParentId !== undefined || renamingCollectionId) {
      window.setTimeout(() => {
        colInputRef.current?.focus();
        colInputRef.current?.select();
      }, 10);
    }
  }, [creatingCollectionParentId, renamingCollectionId]);

  useEffect(() => {
    if (creatingTag) {
      window.setTimeout(() => newTagInputRef.current?.focus(), 10);
    }
  }, [creatingTag]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      tagDragCleanupRef.current?.();
      tagDragCleanupRef.current = null;
      trackDragCleanupRef.current?.();
      trackDragCleanupRef.current = null;
    };
  }, []);

  const query = searchQuery.trim().toLowerCase();
  const normalizedTagQuery = query.replace(/^#+/, "");
  const hasQuery = query.length > 0;

  const matchTrack = (tr: Track | undefined) => {
    if (!tr) return false;
    if (!hasQuery) return true;
    if (tr.title.toLowerCase().includes(query) || tr.artist.toLowerCase().includes(query)) {
      return true;
    }
    const tags = trackTags[tr.id];
    if (tags && normalizedTagQuery.length > 0) {
      return tags.some((tg) => tg.toLowerCase().includes(normalizedTagQuery));
    }
    return false;
  };

  // Unified deduplicated track list across all imported folders & loose single files
  const allTrackIds = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const f of folders) {
      for (const id of collectFolderTrackIds(f)) {
        if (tracks[id] && !seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
    }
    for (const id of singleTrackIds) {
      if (tracks[id] && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }, [folders, singleTrackIds, tracks]);

  const filteredAllTrackIds = useMemo(
    () => allTrackIds.filter((id) => matchTrack(tracks[id])),
    [allTrackIds, tracks, trackTags, query, hasQuery],
  );

  const favTrackIds = useMemo(
    () => favoriteTrackIds.filter((id) => tracks[id] && matchTrack(tracks[id])),
    [favoriteTrackIds, tracks, trackTags, query, hasQuery],
  );

  const tagGroups = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const id of allTrackIds) {
      const tags = trackTags[id];
      if (!tags) continue;
      for (const tag of tags) {
        const list = map.get(tag);
        if (list) list.push(id);
        else map.set(tag, [id]);
      }
    }
    const orderedNames: string[] = [];
    for (const tg of tagOrder) {
      orderedNames.push(tg);
    }
    for (const tg of map.keys()) {
      if (!orderedNames.includes(tg)) orderedNames.push(tg);
    }
    return orderedNames
      .map((tag) => {
        const ids = map.get(tag) ?? [];
        return {
          tag,
          allIds: ids,
          filteredIds: ids.filter((id) => matchTrack(tracks[id])),
        };
      })
      .filter((g) => !hasQuery || g.filteredIds.length > 0 || g.tag.toLowerCase().includes(normalizedTagQuery));
  }, [allTrackIds, trackTags, tagOrder, tracks, query, normalizedTagQuery, hasQuery]);

  const hasAnyMusic = allTrackIds.length > 0;
  if (settings.sidebarCollapsed) return null;

  const toggleCollectionExpanded = (id: string) => {
    setExpandedCollections((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleTagExpanded = (tag: string) => {
    setExpandedTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  };

  const commitCollectionCreate = () => {
    if (colCreateCommittedRef.current) return;
    colCreateCommittedRef.current = true;
    const name = colDraft.trim();
    const parentId = creatingCollectionParentId;
    setCreatingCollectionParentId(undefined);
    setColDraft("");
    if (name) store.createCollection(name, [], parentId ?? undefined);
  };

  const beginCollectionCreate = (parentId: string | null) => {
    colCreateCommittedRef.current = false;
    setColDraft("");
    setCreatingCollectionParentId(parentId);
  };

  const commitCollectionRename = () => {
    const id = renamingCollectionId;
    const name = colDraft.trim();
    setRenamingCollectionId(null);
    setColDraft("");
    if (id && name) store.renameCollection(id, name);
  };

  const commitNewTag = () => {
    const clean = newTagDraft.trim().replace(/^#+/, "");
    setCreatingTag(false);
    setNewTagDraft("");
    if (clean) store.createLibraryTag(clean);
  };

  const handleTagPointerDown = (e: React.PointerEvent<HTMLDivElement>, idx: number, tag: string) => {
    if (e.button !== 0 || hasQuery || renamingTag === tag || (e.target as HTMLElement).closest("button, input")) return;
    tagDragCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;
    let latestInsert = idx;
    const orderedNames = tagGroups.map((g) => g.tag);

    const scale = settings.uiScale || 1;

    const calcInsert = (clientY: number) => {
      let insertIdx = orderedNames.length;
      let lineTop = 0;
      for (let i = 0; i < orderedNames.length; i += 1) {
        const el = tagRowRefs.current[i];
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (clientY < r.top + r.height / 2) {
          insertIdx = i;
          lineTop = r.top / scale;
          return { insertIdx, lineTop };
        }
        lineTop = r.bottom / scale;
      }
      return { insertIdx, lineTop };
    };

    const onMove = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        active = true;
        suppressTagClickRef.current = true;
        document.body.style.cursor = "grabbing";
      }
      const { insertIdx, lineTop } = calcInsert(ev.clientY);
      latestInsert = insertIdx;
      setTagDrag({
        fromIdx: idx,
        insertIdx,
        tag,
        x: ev.clientX / scale,
        y: ev.clientY / scale,
        lineTop,
      });
    };

    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      tagDragCleanupRef.current = null;
      document.body.style.cursor = "";
      if (active) {
        window.setTimeout(() => {
          suppressTagClickRef.current = false;
        }, 0);
        if (commit && latestInsert !== idx && latestInsert !== idx + 1) {
          store.reorderTags(orderedNames, idx, latestInsert);
        }
        setTagDrag(null);
      }
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    tagDragCleanupRef.current = () => finish(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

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
        id: "new-col",
        label: t(lang, "collectionNew"),
        icon: <IconFolderOutline size={15} />,
        onClick: () => beginCollectionCreate(null),
      },
      {
        id: "new-tag",
        label: t(lang, "tagNew"),
        icon: <IconTag size={15} />,
        onClick: () => setCreatingTag(true),
      },
      {
        id: "add-folder",
        label: t(lang, "menuAddFolder"),
        icon: <IconFolderOutline size={15} />,
        separatorBefore: true,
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

  const renderAppendAction = (ids: string[]) => (
    <div className="sidebar-row-actions">
      <button
        type="button"
        className="icon-btn"
        style={{ width: 22, height: 22 }}
        title={t(lang, "tipReplacePlay")}
        onClick={(e) => {
          e.stopPropagation();
          store.replaceAndPlay(ids, 0);
        }}
      >
        <IconReplacePlay size={13} />
      </button>
      <button
        type="button"
        className="icon-btn"
        style={{ width: 22, height: 22 }}
        title={t(lang, "tipAppend")}
        onClick={(e) => {
          e.stopPropagation();
          store.appendToActivePlaylist(ids);
        }}
      >
        <IconPlus size={13} />
      </button>
    </div>
  );

  const renderTrackActions = (id: string) => {
    const isFav = favoriteTrackIds.includes(id);
    return (
      <div className="sidebar-row-actions">
        <button
          type="button"
          className={`icon-btn fav-btn${isFav ? " active" : ""}`}
          style={{ width: 24, height: 24 }}
          title={t(lang, isFav ? "tipUnfav" : "tipFav")}
          onClick={(e) => {
            e.stopPropagation();
            store.toggleFavoriteTrack(id);
          }}
        >
          <IconHeart size={13} filled={isFav} />
        </button>
        <button
          type="button"
          className="icon-btn"
          style={{ width: 24, height: 24 }}
          title={t(lang, "tipAppend")}
          onClick={(e) => {
            e.stopPropagation();
            store.appendToActivePlaylist([id]);
          }}
        >
          <IconPlus size={13} />
        </button>
      </div>
    );
  };

  const openTrackMenu = (
    e: React.MouseEvent,
    id: string,
    trailingEntry?: ContextMenuEntry,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const tr = tracks[id];
    const items: ContextMenuEntry[] = [];
    if (tr) {
      const flatCols = flattenCollections(collections);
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
        onClick: () => onEditTrackTags(tr),
      });
      items.push({
        id: "reveal",
        label: t(lang, "menuRevealInFolder"),
        icon: <IconFolderOutline size={14} />,
        onClick: () => void backend.revealInFileManager(tr.path),
      });
    }
    if (trailingEntry) items.push(trailingEntry);
    onContextMenu(e.clientX, e.clientY, items);
  };

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>, tr: Track) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    trackDragCleanupRef.current?.();
    const scale = settings.uiScale || 1;
    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;
    let latestColId: string | null = null;

    const onMove = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
        active = true;
        document.body.style.cursor = "grabbing";
      }
      const elUnder = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const targetEl = elUnder?.closest(
        "[data-collection-id], [data-tag-name], [data-playlist-id], [data-drop-fav]",
      ) as HTMLElement | null;
      document.querySelectorAll(".drop-target-hot").forEach((el) => {
        if (el !== targetEl) el.classList.remove("drop-target-hot");
      });
      if (targetEl && !targetEl.classList.contains("drop-target-hot")) {
        targetEl.classList.add("drop-target-hot");
      }
      latestColId = targetEl?.getAttribute("data-collection-id") ?? null;
      setTrackDrag({
        track: tr,
        x: ev.clientX / scale,
        y: ev.clientY / scale,
        hoverColId: latestColId,
      });
    };

    const finish = (commit: boolean, ev?: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      trackDragCleanupRef.current = null;
      document.body.style.cursor = "";
      document.querySelectorAll(".drop-target-hot").forEach((el) => el.classList.remove("drop-target-hot"));
      if (active) {
        if (commit && ev) {
          const elUnder = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
          const targetEl = elUnder?.closest(
            "[data-collection-id], [data-tag-name], [data-playlist-id], [data-drop-fav]",
          ) as HTMLElement | null;
          const colId = targetEl?.getAttribute("data-collection-id");
          const tagName = targetEl?.getAttribute("data-tag-name");
          const plId = targetEl?.getAttribute("data-playlist-id");
          const isFavTarget = targetEl?.hasAttribute("data-drop-fav");
          if (colId) store.addTracksToCollection(colId, [tr.id]);
          else if (tagName) store.addTrackTag(tr.id, tagName);
          else if (plId) store.appendToPlaylist(plId, [tr.id]);
          else if (isFavTarget && !favoriteTrackIds.includes(tr.id)) store.toggleFavoriteTrack(tr.id);
        }
        setTrackDrag(null);
      }
    };
    const onUp = (ev: PointerEvent) => finish(true, ev);
    const onCancel = () => finish(false);
    trackDragCleanupRef.current = () => finish(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const renderTrackRow = (
    key: string,
    id: string,
    groupIds: string[],
    trailingEntry?: ContextMenuEntry,
  ) => {
    const tr = tracks[id];
    if (!tr) return null;
    const active = playback.currentTrackId === id;
    return (
      <div
        key={key}
        className={`sidebar-row child${active ? " active" : ""}${
          trackDrag?.track.id === id ? " dragging-source" : ""
        }`}
        onPointerDown={(e) => handleTrackPointerDown(e, tr)}
        onDoubleClick={() => store.replaceAndPlay(groupIds, groupIds.indexOf(id))}
        onContextMenu={(e) => openTrackMenu(e, id, trailingEntry)}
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
  };

  return (
    <aside className="sidebar" style={{ width: settings.sidebarWidth }}>
      {/* Top bar: search icon + collapse icon */}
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
        <button
          type="button"
          className="icon-btn"
          title={t(lang, "tipCollapse")}
          onClick={() => store.setSidebarCollapsed(true)}
        >
          <IconSidebarToggle size={16} collapsed={false} />
        </button>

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
      </div>

      {/* Scrollable Raindrop-style library list */}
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
            {/* 1. Pinned Favorites & All Tracks */}
            {(!hasQuery || favTrackIds.length > 0) && (
              <>
                <div
                  className="sidebar-row folder"
                  data-drop-fav="true"
                  role="button"
                  tabIndex={0}
                  onClick={() => store.setFavoritesExpanded(!favoritesExpanded)}
                  onKeyDown={onActivateKey(() => store.setFavoritesExpanded(!favoritesExpanded))}
                  onContextMenu={(e) => {
                    if (favTrackIds.length === 0) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onContextMenu(e.clientX, e.clientY, [
                      {
                        id: "play",
                        label: t(lang, "tipReplacePlay"),
                        icon: <IconReplacePlay size={14} />,
                        onClick: () => store.replaceAndPlay(favTrackIds, 0),
                      },
                      {
                        id: "append",
                        label: t(lang, "tipAppend"),
                        icon: <IconPlus size={14} />,
                        onClick: () => store.appendToActivePlaylist(favTrackIds),
                      },
                    ]);
                  }}
                >
                  <div className="folder-badge fav">
                    <IconHeart size={16} filled />
                  </div>
                  <div className="sidebar-row-text">
                    <span className="sidebar-row-title">{t(lang, "favCollection")}</span>
                    <span className="sidebar-row-sub">{formatTrackCount(lang, favTrackIds.length)}</span>
                  </div>
                  {favTrackIds.length > 0 && renderAppendAction(favTrackIds)}
                </div>

                {(favoritesExpanded || hasQuery) && favTrackIds.length > 0 && (
                  <div className="sidebar-children">
                    {favTrackIds.map((id) =>
                      renderTrackRow(`fav_${id}`, id, favTrackIds, {
                        id: "unfav",
                        label: t(lang, "tipUnfav"),
                        icon: <IconHeart size={14} />,
                        separatorBefore: true,
                        onClick: () => store.toggleFavoriteTrack(id),
                      }),
                    )}
                  </div>
                )}
              </>
            )}

            {(!hasQuery || filteredAllTrackIds.length > 0) && (
              <>
                <div
                  className="sidebar-row folder"
                  role="button"
                  tabIndex={0}
                  onClick={() => setAllExpanded((v) => !v)}
                  onKeyDown={onActivateKey(() => setAllExpanded((v) => !v))}
                  onContextMenu={(e) => {
                    if (filteredAllTrackIds.length === 0) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onContextMenu(e.clientX, e.clientY, [
                      {
                        id: "play",
                        label: t(lang, "tipReplacePlay"),
                        icon: <IconReplacePlay size={14} />,
                        onClick: () => store.replaceAndPlay(filteredAllTrackIds, 0),
                      },
                      {
                        id: "append",
                        label: t(lang, "tipAppend"),
                        icon: <IconPlus size={14} />,
                        onClick: () => store.appendToActivePlaylist(filteredAllTrackIds),
                      },
                    ]);
                  }}
                >
                  <div className="folder-badge">
                    <IconMusicNote size={16} />
                  </div>
                  <div className="sidebar-row-text">
                    <span className="sidebar-row-title">{t(lang, "allTracks")}</span>
                    <span className="sidebar-row-sub">{formatTrackCount(lang, filteredAllTrackIds.length)}</span>
                  </div>
                  {filteredAllTrackIds.length > 0 && renderAppendAction(filteredAllTrackIds)}
                </div>

                {(allExpanded || hasQuery) && filteredAllTrackIds.length > 0 && (
                  <div className="sidebar-children">
                    {filteredAllTrackIds.map((id) =>
                      renderTrackRow(
                        `all_${id}`,
                        id,
                        filteredAllTrackIds,
                        singleTrackIds.includes(id)
                          ? {
                              id: "rm-single",
                              label: t(lang, "menuRemoveFromLib"),
                              icon: <IconTrash size={14} />,
                              danger: true,
                              separatorBefore: true,
                              onClick: () => store.removeSingleTrack(id),
                            }
                          : undefined,
                      ),
                    )}
                  </div>
                )}
              </>
            )}

            {/* 2. Collections (Raindrop-style virtual collections) */}
            <div className="sidebar-sep" />
            <div className="sidebar-section-head">
              <span>{t(lang, "secCollections")}</span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                title={t(lang, "collectionNew")}
                onClick={() => {
                  setColDraft("");
                  setCreatingCollectionParentId(null);
                }}
              >
                <IconPlus size={12} />
              </button>
            </div>

            {(() => {
              const collectColTrackIds = (c: Collection): string[] => {
                const seen = new Set<string>();
                const out: string[] = [];
                const walk = (node: Collection) => {
                  for (const id of node.trackIds) {
                    if (tracks[id] && !seen.has(id)) {
                      seen.add(id);
                      out.push(id);
                    }
                  }
                  if (node.children) {
                    for (const child of node.children) walk(child);
                  }
                };
                walk(c);
                return out;
              };

              const hasMatchingColName = (c: Collection): boolean => {
                if (c.name.toLowerCase().includes(query)) return true;
                return (c.children ?? []).some(hasMatchingColName);
              };

              const renderCollectionNode = (col: Collection, depth: number) => {
                const directIds = col.trackIds.filter((id) => tracks[id] && matchTrack(tracks[id]));
                const allIds = collectColTrackIds(col).filter((id) => matchTrack(tracks[id]));
                const kids = depth + 1 < MAX_COLLECTION_DEPTH ? (col.children ?? []) : [];
                if (hasQuery && allIds.length === 0 && !hasMatchingColName(col)) return null;
                const isOpen = hasQuery || expandedCollections.has(col.id);
                const isRenaming = renamingCollectionId === col.id;
                const isDropHot = trackDrag?.hoverColId === col.id;
                const isCreatingChild =
                  depth + 1 < MAX_COLLECTION_DEPTH && creatingCollectionParentId === col.id;
                return (
                  <div
                    key={col.id}
                    data-collection-id={col.id}
                    className={isDropHot ? "sidebar-tag-group-wrap drop-hot" : undefined}
                    style={depth > 0 ? { paddingLeft: 14 } : undefined}
                  >
                    <div
                      className={`sidebar-row folder${isOpen ? " open" : ""}${
                        ctxTargetKey === `col:${col.id}` ? " ctx-target" : ""
                      }`}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        if (!isRenaming) toggleCollectionExpanded(col.id);
                      }}
                      onKeyDown={onActivateKey(() => {
                        if (!isRenaming) toggleCollectionExpanded(col.id);
                      })}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setCtxTargetKey(`col:${col.id}`);
                        const entries: ContextMenuEntry[] = [];
                        if (allIds.length > 0) {
                          entries.push(
                            {
                              id: "play",
                              label: t(lang, "tipReplacePlay"),
                              icon: <IconReplacePlay size={14} />,
                              onClick: () => store.replaceAndPlay(allIds, 0),
                            },
                            {
                              id: "append",
                              label: t(lang, "tipAppend"),
                              icon: <IconPlus size={14} />,
                              onClick: () => store.appendToActivePlaylist(allIds),
                            },
                          );
                        }
                        if (depth + 1 < MAX_COLLECTION_DEPTH) {
                          entries.push({
                            id: "new-sub-col",
                            label: t(lang, "collectionNewSub"),
                            icon: <IconPlus size={14} />,
                            separatorBefore: entries.length > 0,
                            onClick: () => {
                              setExpandedCollections((prev) => new Set(prev).add(col.id));
                              beginCollectionCreate(col.id);
                            },
                          });
                        }
                        entries.push(
                          {
                            id: "import-folder",
                            label: t(lang, "menuAddFolder"),
                            icon: <IconFolderOutline size={14} />,
                            separatorBefore: entries.length > 0 && depth + 1 >= MAX_COLLECTION_DEPTH,
                            onClick: () => void store.importFoldersToCollection(col.id),
                          },
                          {
                            id: "import-files",
                            label: t(lang, "menuAddFiles"),
                            icon: <IconMusicNote size={14} />,
                            onClick: () => void store.importFilesToCollection(col.id),
                          },
                          {
                            id: "set-cover",
                            label: t(lang, "collectionSetCover"),
                            icon: <IconImage size={14} />,
                            onClick: () => void store.setCollectionCover(col.id),
                          },
                        );
                        if (col.coverPath) {
                          entries.push({
                            id: "clear-cover",
                            label: t(lang, "collectionClearCover"),
                            icon: <IconTrash size={14} />,
                            onClick: () => store.clearCollectionCover(col.id),
                          });
                        }
                        entries.push(
                          {
                            id: "rename",
                            label: t(lang, "plRename"),
                            icon: <IconEdit size={14} />,
                            onClick: () => {
                              setColDraft(col.name);
                              setRenamingCollectionId(col.id);
                            },
                          },
                          {
                            id: "delete",
                            label: t(lang, "collectionDelete"),
                            icon: <IconTrash size={14} />,
                            danger: true,
                            separatorBefore: true,
                            onClick: () => store.deleteCollection(col.id),
                          },
                        );
                        onContextMenu(e.clientX, e.clientY, entries);
                      }}
                    >
                      <div className="folder-badge" style={{ overflow: "hidden" }}>
                        {col.coverUrl ? (
                          <img
                            src={col.coverUrl}
                            alt={col.name}
                            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                          />
                        ) : (
                          <IconFolderOutline size={17} />
                        )}
                      </div>
                      {isRenaming ? (
                        <input
                          ref={colInputRef}
                          className="sidebar-inline-input"
                          value={colDraft}
                          onChange={(e) => setColDraft(e.target.value)}
                          onBlur={commitCollectionRename}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitCollectionRename();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setRenamingCollectionId(null);
                              setColDraft("");
                            }
                          }}
                        />
                      ) : (
                        <>
                          <div className="sidebar-row-text">
                            <span className="sidebar-row-title">{col.name}</span>
                            <span className="sidebar-row-sub">{formatTrackCount(lang, allIds.length)}</span>
                          </div>
                          {allIds.length > 0 && renderAppendAction(allIds)}
                        </>
                      )}
                    </div>

                    {(isOpen || isCreatingChild) && (kids.length > 0 || directIds.length > 0 || isCreatingChild) && (
                      <div className="sidebar-children">
                        {kids.map((child) => renderCollectionNode(child, depth + 1))}
                        {isCreatingChild && (
                          <div className="sidebar-row tag-row" style={{ paddingLeft: 14 }}>
                            <span className="sidebar-tag-icon">
                              <IconFolderOutline size={14} />
                            </span>
                            <input
                              ref={colInputRef}
                              className="sidebar-inline-input"
                              value={colDraft}
                              placeholder={t(lang, "collectionNewSub")}
                              onChange={(e) => setColDraft(e.target.value)}
                              onBlur={commitCollectionCreate}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  commitCollectionCreate();
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  setCreatingCollectionParentId(undefined);
                                  setColDraft("");
                                }
                              }}
                            />
                          </div>
                        )}
                        {directIds.map((id) =>
                          renderTrackRow(`col_${col.id}_${id}`, id, allIds, {
                            id: "rm-col",
                            label: t(lang, "menuRemoveFromLib"),
                            icon: <IconTrash size={14} />,
                            danger: true,
                            separatorBefore: true,
                            onClick: () => store.removeTrackFromCollection(col.id, id),
                          }),
                        )}
                      </div>
                    )}
                  </div>
                );
              };

              return collections.map((col) => renderCollectionNode(col, 0));
            })()}

            {creatingCollectionParentId === null && (
              <div className="sidebar-row tag-row">
                <span className="sidebar-tag-icon">
                  <IconFolderOutline size={14} />
                </span>
                <input
                  ref={colInputRef}
                  className="sidebar-inline-input"
                  value={colDraft}
                  placeholder={t(lang, "collectionNew")}
                  onChange={(e) => setColDraft(e.target.value)}
                  onBlur={commitCollectionCreate}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitCollectionCreate();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setCreatingCollectionParentId(undefined);
                      setColDraft("");
                    }
                  }}
                />
              </div>
            )}

            {/* 3. Flat Tags (Raindrop-style #Tag list, with '+' inline creation & drag reorder) */}
            <div className="sidebar-sep" />
            <div className="sidebar-section-head">
              <span>
                {t(lang, "secTags")} ({tagGroups.length})
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                title={t(lang, "tagNew")}
                onClick={() => {
                  setNewTagDraft("");
                  setCreatingTag(true);
                }}
              >
                <IconPlus size={12} />
              </button>
            </div>

            {tagGroups.map(({ tag, allIds, filteredIds }, tagIdx) => {
                  const isOpen = hasQuery || expandedTags.has(tag);
                  const displayIds = hasQuery ? filteredIds : allIds;
                  return (
                    <div key={`tag_grp_${tag}`} data-tag-name={tag}>
                      <div
                        ref={(el) => {
                          tagRowRefs.current[tagIdx] = el;
                        }}
                        className={`sidebar-row tag-row${isOpen ? " open" : ""}${
                          displayIds.length > 0 ? " has-items" : ""
                        }${tagDrag?.fromIdx === tagIdx ? " dragging-source" : ""}${
                          ctxTargetKey === `tag:${tag}` ? " ctx-target" : ""
                        }`}
                        role="button"
                        tabIndex={0}
                        onPointerDown={(e) => handleTagPointerDown(e, tagIdx, tag)}
                        onClick={() => {
                          if (renamingTag === tag) return;
                          if (suppressTagClickRef.current) {
                            suppressTagClickRef.current = false;
                            return;
                          }
                          toggleTagExpanded(tag);
                        }}
                        onKeyDown={onActivateKey(() => {
                          if (renamingTag !== tag) toggleTagExpanded(tag);
                        })}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setCtxTargetKey(`tag:${tag}`);
                          onContextMenu(e.clientX, e.clientY, [
                            ...(displayIds.length > 0
                              ? [
                                  {
                                    id: "play",
                                    label: t(lang, "tipReplacePlay"),
                                    icon: <IconReplacePlay size={14} />,
                                    onClick: () => store.replaceAndPlay(displayIds, 0),
                                  },
                                  {
                                    id: "append",
                                    label: t(lang, "tipAppend"),
                                    icon: <IconPlus size={14} />,
                                    onClick: () => store.appendToActivePlaylist(displayIds),
                                  },
                                ]
                              : []),
                            {
                              id: "import-folder-tag",
                              label: t(lang, "menuAddFolder"),
                              icon: <IconFolderOutline size={14} />,
                              separatorBefore: displayIds.length > 0,
                              onClick: () => void store.importFoldersToTag(tag),
                            },
                            {
                              id: "import-files-tag",
                              label: t(lang, "menuAddFiles"),
                              icon: <IconMusicNote size={14} />,
                              onClick: () => void store.importFilesToTag(tag),
                            },
                            {
                              id: "rename-tag",
                              label: t(lang, "plRename"),
                              icon: <IconEdit size={14} />,
                              separatorBefore: true,
                              onClick: () => {
                                setRenamingTag(tag);
                                setRenameTagDraft(tag);
                              },
                            },
                            {
                              id: "delete",
                              label: t(lang, "tagDelete"),
                              icon: <IconTrash size={14} />,
                              danger: true,
                              onClick: () => store.deleteLibraryTag(tag),
                            },
                          ]);
                        }}
                      >
                        <span className="sidebar-tag-icon">
                          <IconTag size={14} />
                        </span>
                        {renamingTag === tag ? (
                          <input
                            ref={renameTagInputRef}
                            className="sidebar-inline-input"
                            value={renameTagDraft}
                            onClick={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                            onChange={(e) => setRenameTagDraft(e.target.value)}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === "Enter") {
                                store.renameLibraryTag(tag, renameTagDraft);
                                setRenamingTag(null);
                              } else if (e.key === "Escape") {
                                setRenamingTag(null);
                              }
                            }}
                            onBlur={() => {
                              store.renameLibraryTag(tag, renameTagDraft);
                              setRenamingTag(null);
                            }}
                          />
                        ) : (
                          <span className="sidebar-tag-name">{tag}</span>
                        )}
                        <span className="sidebar-col-tail">
                          <span className="sidebar-tag-count">{displayIds.length}</span>
                          {displayIds.length > 0 && (
                            <span className="sidebar-col-hover-btns">
                              <button
                                type="button"
                                className="icon-btn"
                                style={{ width: 22, height: 22 }}
                                title={t(lang, "tipReplacePlay")}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  store.replaceAndPlay(displayIds, 0);
                                }}
                              >
                                <IconReplacePlay size={13} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                style={{ width: 22, height: 22 }}
                                title={t(lang, "tipAppend")}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  store.appendToActivePlaylist(displayIds);
                                }}
                              >
                                <IconPlus size={13} />
                              </button>
                            </span>
                          )}
                        </span>
                      </div>

                      {isOpen && displayIds.length > 0 && (
                        <div className="sidebar-children">
                          {displayIds.map((id) =>
                            renderTrackRow(`tag_${tag}_${id}`, id, displayIds, {
                              id: "rm-tag",
                              label: t(lang, "menuRemoveFromLib"),
                              icon: <IconTrash size={14} />,
                              danger: true,
                              separatorBefore: true,
                              onClick: () => store.removeTrackTag(id, tag),
                            }),
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

            {creatingTag && (
              <div className="sidebar-row tag-row">
                <span className="sidebar-tag-icon">
                  <IconTag size={14} />
                </span>
                <input
                  ref={newTagInputRef}
                  className="sidebar-inline-input"
                  value={newTagDraft}
                  placeholder={t(lang, "tagNew").replace(/\.+$/, "")}
                  onChange={(e) => setNewTagDraft(e.target.value)}
                  onBlur={commitNewTag}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitNewTag();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setCreatingTag(false);
                      setNewTagDraft("");
                    }
                  }}
                />
              </div>
            )}
          </>
        )}
      </div>

      {/* Drag divider to resize sidebar width (200-420px) */}
      <div
        className={`sidebar-resizer${draggingResize ? " dragging" : ""}`}
        onPointerDown={startResize}
      />

      {tagDrag && (
        <>
          <div
            className="drag-insert-line"
            style={{ top: tagDrag.lineTop, left: 10, width: settings.sidebarWidth - 20 }}
          />
          <div
            className="drag-ghost"
            style={{
              left: tagDrag.x + 12,
              top: tagDrag.y - 16,
              padding: "6px 12px",
              minWidth: 0,
            }}
          >
            <IconTag size={13} />
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>{tagDrag.tag}</span>
          </div>
        </>
      )}
      {trackDrag && (
        <div
          className="drag-ghost"
          style={{
            left: trackDrag.x + 12,
            top: trackDrag.y - 18,
            padding: "6px 12px",
            minWidth: 0,
          }}
        >
          <IconMusicNote size={13} />
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>{trackDrag.track.title}</span>
        </div>
      )}
    </aside>
  );
}
