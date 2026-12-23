import { useEffect, useMemo, useRef, useState } from "react";
import { formatTrackCount, t } from "../theme/i18n";
import {
  IconClose,
  IconDiscPlaceholder,
  IconFolder,
  IconFolderOutline,
  IconHeart,
  IconMusicNote,
  IconPlus,
  IconReplacePlay,
  IconSearch,
  IconSidebarToggle,
  IconTrash,
} from "../theme/icons";
import type { ContextMenuEntry, Track } from "../types/player";
import type { ZeotropeStore } from "../state/useStore";

interface SidebarProps {
  store: ZeotropeStore;
  onContextMenu: (x: number, y: number, entries: ContextMenuEntry[]) => void;
}

export function Sidebar({ store, onContextMenu }: SidebarProps) {
  const {
    settings,
    tracks,
    folders,
    singleTrackIds,
    favoriteTrackIds,
    favoriteFolderIds,
    expandedFolderIds,
    favoritesExpanded,
    singlesExpanded,
    searchQuery,
    playback,
  } = store;
  const lang = settings.lang;

  const [searchOpen, setSearchOpen] = useState(false);
  const [draftQuery, setDraftQuery] = useState(searchQuery);
  const [isComposing, setIsComposing] = useState(false);
  const [draggingResize, setDraggingResize] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const query = searchQuery.trim().toLowerCase();
  const hasQuery = query.length > 0;

  const matchTrack = (tr: Track | undefined) => {
    if (!tr) return false;
    if (!hasQuery) return true;
    return (
      tr.title.toLowerCase().includes(query) ||
      tr.artist.toLowerCase().includes(query) ||
      tr.album.toLowerCase().includes(query)
    );
  };

  const filteredFolders = useMemo(() => {
    const out = [];
    for (const folder of folders) {
      const folderNameHit = hasQuery && folder.name.toLowerCase().includes(query);
      const matchedTrackIds = folder.trackIds.filter((id) => {
        const tr = tracks[id];
        return folderNameHit ? !!tr : matchTrack(tr);
      });
      if (!hasQuery || folderNameHit || matchedTrackIds.length > 0) {
        out.push({ folder, trackIds: matchedTrackIds });
      }
    }
    return out;
  }, [folders, tracks, query, hasQuery]);

  const filteredSingles = useMemo(
    () => singleTrackIds.filter((id) => matchTrack(tracks[id])),
    [singleTrackIds, tracks, query, hasQuery],
  );

  const favFolders = useMemo(
    () => folders.filter((f) => favoriteFolderIds.includes(f.id) && (!hasQuery || f.name.toLowerCase().includes(query))),
    [folders, favoriteFolderIds, query, hasQuery],
  );

  const favTracks = useMemo(
    () => favoriteTrackIds.filter((id) => matchTrack(tracks[id])),
    [favoriteTrackIds, tracks, query, hasQuery],
  );

  const favAllTrackIds = useMemo(() => {
    const set = new Set<string>();
    for (const f of favFolders) {
      for (const id of f.trackIds) set.add(id);
    }
    for (const id of favTracks) set.add(id);
    return Array.from(set);
  }, [favFolders, favTracks]);

  const hasAnyMusic = folders.length > 0 || singleTrackIds.length > 0;

  if (settings.sidebarCollapsed) return null;

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = settings.sidebarWidth;
    setDraggingResize(true);

    const onMove = (ev: PointerEvent) => {
      const delta = (ev.clientX - startX) / settings.uiScale;
      store.setSidebarWidth(startW + delta);
    };
    const onUp = () => {
      setDraggingResize(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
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

  return (
    <aside className="sidebar" style={{ width: settings.sidebarWidth }}>
      {/* Top bar: pure search icon + collapse icon */}
      <div className="sidebar-top">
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

                {(favoritesExpanded || hasQuery) && (
                  <>
                    {favFolders.length === 0 && favTracks.length === 0 && (
                      <div style={{ padding: "4px 12px 8px 28px", fontSize: 11.5, color: "var(--text-muted)" }}>
                        {t(lang, "emptyFavorites")}
                      </div>
                    )}
                    {favFolders.map((ff) => (
                      <div
                        key={`fav_f_${ff.id}`}
                        className="sidebar-row child"
                        onDoubleClick={() => store.replaceAndPlay(ff.trackIds, 0)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onContextMenu(e.clientX, e.clientY, [
                            {
                              id: "play",
                              label: t(lang, "tipReplacePlay"),
                              icon: <IconReplacePlay size={14} />,
                              onClick: () => store.replaceAndPlay(ff.trackIds, 0),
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
                          <span className="sidebar-row-sub">{formatTrackCount(lang, ff.trackIds.length)}</span>
                        </div>
                      </div>
                    ))}
                    {favTracks.map((id) => {
                      const tr = tracks[id];
                      if (!tr) return null;
                      const active = playback.currentTrackId === id;
                      return (
                        <div
                          key={`fav_t_${id}`}
                          className={`sidebar-row child${active ? " active" : ""}`}
                          onDoubleClick={() => store.replaceAndPlay(favAllTrackIds, favAllTrackIds.indexOf(id))}
                        >
                          <div className="cover-thumb" style={{ width: 26, height: 26, borderRadius: 5 }}>
                            {tr.coverUrl ? <img src={tr.coverUrl} alt="" /> : <IconDiscPlaceholder size={14} />}
                          </div>
                          <div className="sidebar-row-text">
                            <span className="sidebar-row-title child-title">{tr.title}</span>
                            <span className="sidebar-row-sub">{tr.artist}</span>
                          </div>
                        </div>
                      );
                    })}
                  </>
                )}
                <div className="sidebar-sep" />
              </>
            )}

            {/* Independent folders (NO auto-expand on play; auto-expand only during search) */}
            {filteredFolders.map(({ folder, trackIds }) => {
              const isExpanded = hasQuery || expandedFolderIds.has(folder.id);
              const isFav = favoriteFolderIds.includes(folder.id);
              const hasActiveTrack = !!playback.currentTrackId && folder.trackIds.includes(playback.currentTrackId);
              return (
                <div key={folder.id}>
                  <div
                    className={`sidebar-row folder${hasActiveTrack && !isExpanded ? " active" : ""}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => store.toggleFolderExpanded(folder.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onContextMenu(e.clientX, e.clientY, [
                        {
                          id: "replace-play",
                          label: t(lang, "tipReplacePlay"),
                          icon: <IconReplacePlay size={14} />,
                          onClick: () => store.replaceAndPlay(folder.trackIds, 0),
                        },
                        {
                          id: "append",
                          label: t(lang, "tipAppend"),
                          icon: <IconPlus size={14} />,
                          onClick: () => store.appendToActivePlaylist(folder.trackIds),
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
                    <div className="folder-badge">
                      <IconFolder size={17} />
                    </div>
                    <div className="sidebar-row-text">
                      <span className="sidebar-row-title">{folder.name}</span>
                      <span className="sidebar-row-sub">{formatTrackCount(lang, folder.trackIds.length)}</span>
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
                        onClick={() => store.replaceAndPlay(folder.trackIds, 0)}
                      >
                        <IconReplacePlay size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 24, height: 24 }}
                        title={t(lang, "tipAppend")}
                        onClick={() => store.appendToActivePlaylist(folder.trackIds)}
                      >
                        <IconPlus size={13} />
                      </button>
                    </div>
                  </div>

                  {isExpanded &&
                    trackIds.map((id) => {
                      const tr = tracks[id];
                      if (!tr) return null;
                      const active = playback.currentTrackId === id;
                      return (
                        <div
                          key={`${folder.id}_${id}`}
                          className={`sidebar-row child${active ? " active" : ""}`}
                          onClick={() => store.playTrack(id)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onContextMenu(e.clientX, e.clientY, [
                              {
                                id: "play",
                                label: t(lang, "menuPlayNow"),
                                onClick: () => store.playTrack(id),
                              },
                              {
                                id: "append",
                                label: t(lang, "tipAppend"),
                                icon: <IconPlus size={14} />,
                                onClick: () => store.appendToActivePlaylist([id]),
                              },
                              {
                                id: "remove",
                                label: t(lang, "menuRemoveFromLib"),
                                danger: true,
                                separatorBefore: true,
                                icon: <IconTrash size={14} />,
                                onClick: () => store.removeTrackFromFolder(folder.id, id),
                              },
                            ]);
                          }}
                        >
                          <div className="sidebar-row-text">
                            <span className="sidebar-row-title child-title">{tr.title}</span>
                            <span className="sidebar-row-sub">{tr.artist}</span>
                          </div>
                        </div>
                      );
                    })}
                </div>
              );
            })}

            {/* Implicit Singles Group: 单曲 / Singles */}
            {filteredSingles.length > 0 && (
              <>
                <div className="sidebar-sep" />
                <div
                  className="sidebar-row folder"
                  role="button"
                  tabIndex={0}
                  onClick={() => store.setSinglesExpanded(!singlesExpanded)}
                >
                  <div className="folder-badge">
                    <IconMusicNote size={16} />
                  </div>
                  <div className="sidebar-row-text">
                    <span className="sidebar-row-title">{t(lang, "singlesGroup")}</span>
                    <span className="sidebar-row-sub">{formatTrackCount(lang, filteredSingles.length)}</span>
                  </div>
                </div>
                {(singlesExpanded || hasQuery) &&
                  filteredSingles.map((id) => {
                    const tr = tracks[id];
                    if (!tr) return null;
                    const active = playback.currentTrackId === id;
                    return (
                      <div
                        key={`single_${id}`}
                        className={`sidebar-row single${active ? " active" : ""}`}
                        onClick={() => store.playTrack(id)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onContextMenu(e.clientX, e.clientY, [
                            {
                              id: "play",
                              label: t(lang, "menuPlayNow"),
                              onClick: () => store.playTrack(id),
                            },
                            {
                              id: "append",
                              label: t(lang, "tipAppend"),
                              icon: <IconPlus size={14} />,
                              onClick: () => store.appendToActivePlaylist([id]),
                            },
                            {
                              id: "remove",
                              label: t(lang, "menuRemoveFromLib"),
                              danger: true,
                              separatorBefore: true,
                              icon: <IconTrash size={14} />,
                              onClick: () => store.removeSingleTrack(id),
                            },
                          ]);
                        }}
                      >
                        <div className="cover-thumb" style={{ width: 32, height: 32, borderRadius: 6 }}>
                          {tr.coverUrl ? <img src={tr.coverUrl} alt="" /> : <IconDiscPlaceholder size={16} />}
                        </div>
                        <div className="sidebar-row-text">
                          <span className="sidebar-row-title child-title">{tr.title}</span>
                          <span className="sidebar-row-sub">{tr.artist}</span>
                        </div>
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
    </aside>
  );
}
