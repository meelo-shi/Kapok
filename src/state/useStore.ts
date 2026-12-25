/**
 * @file Central React state store for Kapok.
 *
 * Manages library collections, playlists, settings, theme/scale synchronization, debounced
 * `localStorage` persistence, live `libmpv` event subscriptions, and lazy waveform/lyrics loading.
 * All IPC and cross-state side effects are kept outside React state updater functions.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  backend,
  isTauri,
  listenEvent,
  pickFilesDialog,
  pickFoldersDialog,
  pickImageDialog,
  toAssetUrl,
} from "../lib/tauri";
import { linearToDb } from "../lib/format";
import { t, type Lang } from "../theme/i18n";
import {
  DEFAULT_TRACK_TAGS,
  TAG_KEYS,
  type AccentId,
  type AppSettings,
  type FolderGroup,
  type LyricLine,
  type PlaybackMode,
  type PlaybackState,
  type Playlist,
  type PlaylistViewMode,
  type RowHeightMode,
  type RowWidthMode,
  type Track,
  type TrackTagKey,
  type UiScale,
} from "../types/player";
import {
  STORAGE_KEY,
  buildFolderGroup,
  collectAllFolderIds,
  collectFolderTrackIds,
  collectReferencedTrackIds,
  collectRemovedFolderIds,
  indexFoldersByPath,
  loadInitialState,
  makeId,
  normalizePathKey,
  pickNextPlaylistIndex,
  pruneTrackRecord,
  removeFolderInTree,
  removeTrackInTree,
  resolvePlayingPlaylist,
  stripTransientTrackUrls,
  type PersistedState,
} from "./libraryState";

export { collectFolderTrackIds };

export function useZeotropeStore() {
  const initial = useMemo(() => loadInitialState(), []);
  const [settings, setSettings] = useState<AppSettings>(initial.settings);
  const [tracks, setTracks] = useState<Record<string, Track>>(initial.tracks);
  const [folders, setFolders] = useState<FolderGroup[]>(initial.folders);
  const [singleTrackIds, setSingleTrackIds] = useState<string[]>(initial.singleTrackIds);
  const [favoriteTrackIds, setFavoriteTrackIds] = useState<string[]>(initial.favoriteTrackIds);
  const [favoriteFolderIds, setFavoriteFolderIds] = useState<string[]>(initial.favoriteFolderIds);
  const [playlists, setPlaylists] = useState<Playlist[]>(initial.playlists);
  const [activePlaylistId, setActivePlaylistId] = useState<string>(initial.activePlaylistId);
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(() => new Set());
  const [favoritesExpanded, setFavoritesExpanded] = useState(true);
  const [singlesExpanded, setSinglesExpanded] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [zoetropeOpen, setZoetropeOpen] = useState(false);
  const [lyricsState, setLyricsState] = useState<{ trackId: string | null; lines: LyricLine[] }>({
    trackId: null,
    lines: [],
  });
  const [slideDirHint, setSlideDirHint] = useState<{ dir: 1 | -1; at: number }>({ dir: 1, at: 0 });

  const [playback, setPlayback] = useState<PlaybackState>({
    currentTrackId: null,
    currentPlaylistId: null,
    currentPlaylistIndex: null,
    isPlaying: false,
    positionSec: 0,
    durationSec: 0,
    volume: initial.volume,
    muted: false,
    mode: initial.mode,
    waveformPeaks: null,
  });

  const lastCloseTabRef = useRef(0);
  const themeAnimTimerRef = useRef<number | null>(null);
  const isFirstThemeRef = useRef(true);
  const persistTimerRef = useRef<number | null>(null);
  const pendingPersistRef = useRef<PersistedState | null>(null);
  const requestedWaveformIdRef = useRef<string | null>(null);
  const requestedLyricsIdRef = useRef<string | null>(null);

  const flushPersist = useCallback(() => {
    if (persistTimerRef.current) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    const latest = pendingPersistRef.current;
    if (!latest) return;
    pendingPersistRef.current = null;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(latest));
    } catch {
      // Ignore quota errors (future persistence switches to SQLite)
    }
  }, []);

  // Sync theme & accent onto <html> with a gentle 1.5s cross-fade (works even if Windows reduced-motion is ON)
  useEffect(() => {
    const root = document.documentElement;
    if (isFirstThemeRef.current) {
      isFirstThemeRef.current = false;
      root.setAttribute("data-theme", settings.theme);
      root.setAttribute("data-accent", settings.accent);
      return;
    }

    root.classList.add("theme-transitioning");
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        root.setAttribute("data-theme", settings.theme);
        root.setAttribute("data-accent", settings.accent);
      });
    });

    if (themeAnimTimerRef.current) window.clearTimeout(themeAnimTimerRef.current);
    themeAnimTimerRef.current = window.setTimeout(() => {
      root.classList.remove("theme-transitioning");
      themeAnimTimerRef.current = null;
    }, 1620);

    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [settings.theme, settings.accent]);

  // Clear pending animation timer only on unmount
  useEffect(() => {
    return () => {
      if (themeAnimTimerRef.current) {
        window.clearTimeout(themeAnimTimerRef.current);
        themeAnimTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    document.documentElement.style.setProperty("--ui-scale", String(settings.uiScale));
    document.documentElement.lang = settings.lang === "zh" ? "zh-CN" : "en";
  }, [settings.uiScale, settings.lang]);

  // Persist lightweight state to localStorage (debounced; strips transient asset URLs)
  useEffect(() => {
    const { bgImageUrl: _omitBgUrl, ...persistableSettings } = settings;
    pendingPersistRef.current = {
      settings: persistableSettings,
      tracks: stripTransientTrackUrls(tracks),
      folders,
      singleTrackIds,
      favoriteTrackIds,
      favoriteFolderIds,
      playlists,
      activePlaylistId,
      volume: playback.volume,
      mode: playback.mode,
    };

    if (persistTimerRef.current) window.clearTimeout(persistTimerRef.current);
    persistTimerRef.current = window.setTimeout(flushPersist, 300);
  }, [
    settings,
    tracks,
    folders,
    singleTrackIds,
    favoriteTrackIds,
    favoriteFolderIds,
    playlists,
    activePlaylistId,
    playback.volume,
    playback.mode,
    flushPersist,
  ]);

  // Flush any pending persistence snapshot on page unload / close
  useEffect(() => {
    window.addEventListener("beforeunload", flushPersist);
    window.addEventListener("pagehide", flushPersist);
    return () => {
      window.removeEventListener("beforeunload", flushPersist);
      window.removeEventListener("pagehide", flushPersist);
      flushPersist();
    };
  }, [flushPersist]);

  // Active playlist & track helpers
  const activePlaylist = useMemo(
    () => playlists.find((p) => p.id === activePlaylistId) ?? playlists[0],
    [playlists, activePlaylistId],
  );

  const currentTrack = playback.currentTrackId ? tracks[playback.currentTrackId] ?? null : null;

  const stateRef = useRef({
    settings,
    tracks,
    folders,
    singleTrackIds,
    playlists,
    activePlaylist,
    activePlaylistId,
    playback,
    zoetropeOpen,
  });
  stateRef.current = {
    settings,
    tracks,
    folders,
    singleTrackIds,
    playlists,
    activePlaylist,
    activePlaylistId,
    playback,
    zoetropeOpen,
  };

  // Settings mutations
  const toggleTheme = useCallback(
    () => setSettings((s) => ({ ...s, theme: s.theme === "light" ? "dark" : "light" })),
    [],
  );
  const setAccent = useCallback((accent: AccentId) => setSettings((s) => ({ ...s, accent })), []);
  const clearBackgroundImage = useCallback(
    () => setSettings((s) => ({ ...s, bgImagePath: null, bgImageUrl: undefined })),
    [],
  );
  const setBgOpacity = useCallback(
    (bgOpacity: number) =>
      setSettings((s) => ({ ...s, bgOpacity: Math.max(0, Math.min(40, Math.round(bgOpacity))) })),
    [],
  );
  const setBgBlur = useCallback(
    (bgBlur: number) =>
      setSettings((s) => ({ ...s, bgBlur: Math.max(0, Math.min(20, Math.round(bgBlur))) })),
    [],
  );
  const toggleWaveform = useCallback(
    () => setSettings((s) => ({ ...s, waveformEnabled: !s.waveformEnabled })),
    [],
  );
  const setPlaylistViewMode = useCallback(
    (playlistViewMode: PlaylistViewMode) =>
      setSettings((s) => ({ ...s, playlistViewMode })),
    [],
  );
  const setRowWidth = useCallback(
    (rowWidth: RowWidthMode) => setSettings((s) => ({ ...s, rowWidth })),
    [],
  );
  const setRowHeight = useCallback(
    (rowHeight: RowHeightMode) => setSettings((s) => ({ ...s, rowHeight })),
    [],
  );
  const toggleTag = useCallback((key: TrackTagKey) => {
    setSettings((s) => {
      const has = s.enabledTags.includes(key);
      const next = has
        ? s.enabledTags.filter((k) => k !== key)
        : TAG_KEYS.filter((k) => k === key || s.enabledTags.includes(k));
      return { ...s, enabledTags: next };
    });
  }, []);
  const setAllTags = useCallback(
    (keys: TrackTagKey[]) =>
      setSettings((s) => ({ ...s, enabledTags: TAG_KEYS.filter((k) => keys.includes(k)) })),
    [],
  );
  const resetTags = useCallback(
    () => setSettings((s) => ({ ...s, enabledTags: [...DEFAULT_TRACK_TAGS] })),
    [],
  );
  const setUiScale = useCallback((uiScale: UiScale) => setSettings((s) => ({ ...s, uiScale })), []);
  const setLang = useCallback((lang: Lang) => setSettings((s) => ({ ...s, lang })), []);
  const setSidebarWidth = useCallback(
    (width: number) =>
      setSettings((s) => ({ ...s, sidebarWidth: Math.max(200, Math.min(420, Math.round(width))) })),
    [],
  );
  const setSidebarCollapsed = useCallback(
    (sidebarCollapsed: boolean) => setSettings((s) => ({ ...s, sidebarCollapsed })),
    [],
  );

  const chooseBackgroundImage = useCallback(async () => {
    const rawPath = await pickImageDialog();
    if (!rawPath) return;
    const cachedPath = (await backend.prepareBackground(rawPath)) ?? rawPath;
    const url = await toAssetUrl(cachedPath);
    if (!url) return;

    // Show immediately, then silently downscale huge images (>1920px) via Canvas and cache compact JPEG
    setSettings((s) => ({
      ...s,
      bgImagePath: cachedPath,
      bgImageUrl: url,
      bgOpacity: s.bgOpacity > 0 ? s.bgOpacity : 18,
    }));

    if (!cachedPath.endsWith("_1920.jpg")) {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onerror = () => {
        // Keep original cached image if Canvas preload fails
      };
      img.onload = () => {
        const maxDim = 1920;
        if (img.naturalWidth <= maxDim && img.naturalHeight <= maxDim) return;
        const scale = Math.min(maxDim / img.naturalWidth, maxDim / img.naturalHeight);
        const w = Math.round(img.naturalWidth * scale);
        const h = Math.round(img.naturalHeight * scale);
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        try {
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob(
            (blob) => {
              if (!blob) return;
              void blob.arrayBuffer().then(async (buf) => {
                const saved = await backend.saveBackgroundData(cachedPath, Array.from(new Uint8Array(buf)));
                if (!saved) return;
                const compactUrl = await toAssetUrl(saved);
                setSettings((s) =>
                  s.bgImagePath === cachedPath ? { ...s, bgImagePath: saved, bgImageUrl: compactUrl } : s,
                );
              });
            },
            "image/jpeg",
            0.88,
          );
        } catch {
          // Ignore Canvas export / security errors and keep cached original image
        }
      };
      img.src = url;
    }
  }, []);

  // Folder & favorite mutations
  const pruneOrphans = useCallback(
    (nextFolders: FolderGroup[], nextSingles: string[], nextPlaylists: Playlist[]) => {
      const keepTracks = collectReferencedTrackIds(
        nextFolders,
        nextSingles,
        nextPlaylists,
        stateRef.current.playback.currentTrackId,
      );
      setTracks((prev) => pruneTrackRecord(prev, keepTracks));
      setFavoriteTrackIds((prev) => prev.filter((id) => keepTracks.has(id)));
    },
    [],
  );

  const toggleFolderExpanded = useCallback((folderId: string) => {
    setExpandedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }, []);

  const toggleFavoriteTrack = useCallback((trackId: string) => {
    setFavoriteTrackIds((prev) =>
      prev.includes(trackId) ? prev.filter((id) => id !== trackId) : [...prev, trackId],
    );
  }, []);

  const toggleFavoriteFolder = useCallback((folderId: string) => {
    setFavoriteFolderIds((prev) =>
      prev.includes(folderId) ? prev.filter((id) => id !== folderId) : [...prev, folderId],
    );
  }, []);

  const removeFolder = useCallback(
    (folderId: string) => {
      const { folders: curFolders, singleTrackIds: curSingles, playlists: curPlaylists } =
        stateRef.current;
      const removedIds = new Set<string>();
      collectRemovedFolderIds(curFolders, folderId, removedIds);
      const nextFolders = removeFolderInTree(curFolders, folderId);

      setFolders(nextFolders);
      if (removedIds.size > 0) {
        setFavoriteFolderIds((favs) => favs.filter((id) => !removedIds.has(id)));
      }
      pruneOrphans(nextFolders, curSingles, curPlaylists);
    },
    [pruneOrphans],
  );

  const removeSingleTrack = useCallback(
    (trackId: string) => {
      const { folders: curFolders, singleTrackIds: curSingles, playlists: curPlaylists } =
        stateRef.current;
      const nextSingles = curSingles.filter((id) => id !== trackId);
      setSingleTrackIds(nextSingles);
      pruneOrphans(curFolders, nextSingles, curPlaylists);
    },
    [pruneOrphans],
  );

  const removeTrackFromFolder = useCallback(
    (folderId: string, trackId: string) => {
      const { folders: curFolders, singleTrackIds: curSingles, playlists: curPlaylists } =
        stateRef.current;
      const nextFolders = removeTrackInTree(curFolders, folderId, trackId);
      setFolders(nextFolders);
      pruneOrphans(nextFolders, curSingles, curPlaylists);
    },
    [pruneOrphans],
  );

  // Import audio folders / files (handles mixed folder + loose file drops and deduplicates existing root folders)
  const ingestPaths = useCallback(async (paths: string[], asSingles = false) => {
    if (paths.length === 0 || !isTauri()) return;
    const result = await backend.scanPaths(paths);
    if (!result || result.tracks.length === 0) return;

    const newTracks: Record<string, Track> = {};
    const ids: string[] = [];
    for (const tr of result.tracks) {
      const coverUrl = await toAssetUrl(tr.coverPath);
      newTracks[tr.id] = { ...tr, coverUrl };
      ids.push(tr.id);
    }
    setTracks((prev) => ({ ...prev, ...newTracks }));

    const trees = result.folderTrees ?? [];
    if (asSingles || trees.length === 0) {
      setSingleTrackIds((prev) => Array.from(new Set([...prev, ...ids])));
    } else {
      const existingByPath = new Map<string, FolderGroup>();
      indexFoldersByPath(stateRef.current.folders, existingByPath);
      const groups = trees.map((dto) => buildFolderGroup(dto, existingByPath));
      const treeTrackIds = new Set<string>();
      for (const g of groups) {
        for (const tid of collectFolderTrackIds(g)) treeTrackIds.add(tid);
      }

      setFolders((prev) => {
        const next = prev.slice();
        for (const g of groups) {
          const gKey = normalizePathKey(g.path);
          const idx = next.findIndex((f) => normalizePathKey(f.path) === gKey);
          if (idx >= 0) next[idx] = g;
          else next.push(g);
        }
        return next;
      });

      const looseIds = ids.filter((id) => !treeTrackIds.has(id));
      if (looseIds.length > 0) {
        setSingleTrackIds((prev) => Array.from(new Set([...prev, ...looseIds])));
      }
    }

    const targetPlaylistId = stateRef.current.activePlaylistId;
    setPlaylists((prev) =>
      prev.map((pl) =>
        pl.id === targetPlaylistId ? { ...pl, trackIds: [...pl.trackIds, ...ids] } : pl,
      ),
    );
  }, []);

  const refreshLibrary = useCallback(async () => {
    if (!isTauri()) return;
    const {
      folders: curFolders,
      singleTrackIds: curSingles,
      tracks: curTracks,
      playlists: curPlaylists,
      playback: curPb,
    } = stateRef.current;

    const folderPaths = curFolders.map((f) => f.path);
    const singlePaths = curSingles
      .map((id) => curTracks[id]?.path)
      .filter((p): p is string => typeof p === "string" && p.length > 0);
    if (folderPaths.length === 0 && singlePaths.length === 0) return;

    const [folderScan, singleScan] = await Promise.all([
      folderPaths.length > 0 ? backend.scanPaths(folderPaths) : Promise.resolve(null),
      singlePaths.length > 0 ? backend.scanPaths(singlePaths) : Promise.resolve(null),
    ]);

    const refreshedTracks: Record<string, Track> = {};
    for (const scan of [folderScan, singleScan]) {
      if (!scan) continue;
      for (const tr of scan.tracks) {
        const coverUrl = await toAssetUrl(tr.coverPath);
        refreshedTracks[tr.id] = { ...tr, coverUrl };
      }
    }

    const existingByPath = new Map<string, FolderGroup>();
    indexFoldersByPath(curFolders, existingByPath);
    const nextFolders =
      folderPaths.length > 0 && folderScan !== null
        ? (folderScan.folderTrees ?? []).map((dto) => buildFolderGroup(dto, existingByPath))
        : curFolders;

    const nextSingles =
      singlePaths.length > 0 && singleScan !== null
        ? singleScan.tracks.map((tr) => tr.id)
        : curSingles;

    const validFolderIds = new Set<string>();
    collectAllFolderIds(nextFolders, validFolderIds);
    const keepTracks = collectReferencedTrackIds(nextFolders, nextSingles, curPlaylists, curPb.currentTrackId);

    requestedLyricsIdRef.current = null;
    setFolders(nextFolders);
    setSingleTrackIds(nextSingles);
    setFavoriteFolderIds((prev) => prev.filter((id) => validFolderIds.has(id)));
    setTracks((prev) => pruneTrackRecord({ ...prev, ...refreshedTracks }, keepTracks));
    setFavoriteTrackIds((prev) => prev.filter((id) => keepTracks.has(id)));
  }, []);

  const importFolders = useCallback(async () => {
    const paths = await pickFoldersDialog();
    if (paths.length > 0) await ingestPaths(paths, false);
  }, [ingestPaths]);

  const importFiles = useCallback(async () => {
    const paths = await pickFilesDialog();
    if (paths.length > 0) await ingestPaths(paths, true);
  }, [ingestPaths]);

  // Playlist management
  const createPlaylist = useCallback(() => {
    const { playlists: curPlaylists, settings: curSettings } = stateRef.current;
    const id = makeId("pl");
    const name = `${t(curSettings.lang, "newPlaylistPrefix")} ${curPlaylists.length + 1}`;
    setPlaylists((prev) => [...prev, { id, name, trackIds: [] }]);
    setActivePlaylistId(id);
  }, []);

  const renamePlaylist = useCallback((id: string, nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    setPlaylists((prev) => prev.map((pl) => (pl.id === id ? { ...pl, name: trimmed } : pl)));
  }, []);

  const deletePlaylist = useCallback(
    (id: string) => {
      const now = Date.now();
      // Guard against rapid double-click accidentally removing two tabs in sequence.
      if (now - lastCloseTabRef.current < 180) return;
      lastCloseTabRef.current = now;

      const {
        playlists: curPlaylists,
        activePlaylistId: curActiveId,
        folders: curFolders,
        singleTrackIds: curSingles,
        playback: curPb,
      } = stateRef.current;
      if (curPlaylists.length <= 1) return;
      const idx = curPlaylists.findIndex((p) => p.id === id);
      if (idx === -1) return;

      const next = curPlaylists.filter((p) => p.id !== id);
      setPlaylists(next);
      if (curActiveId === id) {
        setActivePlaylistId(next[Math.min(idx, next.length - 1)].id);
      }
      if (curPb.currentPlaylistId === id) {
        setPlayback((pb) => ({ ...pb, currentPlaylistId: null, currentPlaylistIndex: null }));
      }
      pruneOrphans(curFolders, curSingles, next);
    },
    [pruneOrphans],
  );

  const appendToPlaylist = useCallback((playlistId: string, trackIds: string[]) => {
    if (trackIds.length === 0) return;
    setPlaylists((prev) =>
      prev.map((pl) => (pl.id === playlistId ? { ...pl, trackIds: [...pl.trackIds, ...trackIds] } : pl)),
    );
  }, []);

  const appendToActivePlaylist = useCallback(
    (trackIds: string[]) => {
      appendToPlaylist(activePlaylistId, trackIds);
    },
    [activePlaylistId, appendToPlaylist],
  );

  const dedupePlaylist = useCallback(
    (playlistId?: string) => {
      const targetId = playlistId ?? activePlaylistId;
      const targetPl = playlists.find((p) => p.id === targetId);
      if (!targetPl) return;
      const seen = new Map<string, number>();
      const nextIds: string[] = [];
      const indexMap: number[] = [];
      for (const id of targetPl.trackIds) {
        const existing = seen.get(id);
        if (existing !== undefined) {
          indexMap.push(existing);
        } else {
          const newIdx = nextIds.length;
          seen.set(id, newIdx);
          nextIds.push(id);
          indexMap.push(newIdx);
        }
      }
      if (nextIds.length === targetPl.trackIds.length) return;

      setPlaylists((prev) =>
        prev.map((pl) => (pl.id === targetId ? { ...pl, trackIds: nextIds } : pl)),
      );
      setPlayback((pb) => {
        if (pb.currentPlaylistId !== targetId || pb.currentPlaylistIndex === null) return pb;
        const mapped = indexMap[pb.currentPlaylistIndex];
        return mapped !== undefined ? { ...pb, currentPlaylistIndex: mapped } : pb;
      });
    },
    [activePlaylistId, playlists],
  );

  const removeFromActivePlaylist = useCallback(
    (index: number) => {
      setPlaylists((prev) =>
        prev.map((pl) => {
          if (pl.id !== activePlaylistId) return pl;
          const nextIds = pl.trackIds.slice();
          nextIds.splice(index, 1);
          return { ...pl, trackIds: nextIds };
        }),
      );
      setPlayback((pb) => {
        if (pb.currentPlaylistId !== activePlaylistId || pb.currentPlaylistIndex === null) return pb;
        if (index === pb.currentPlaylistIndex) return { ...pb, currentPlaylistIndex: null };
        if (index < pb.currentPlaylistIndex) {
          return { ...pb, currentPlaylistIndex: pb.currentPlaylistIndex - 1 };
        }
        return pb;
      });
    },
    [activePlaylistId],
  );

  const reorderActivePlaylist = useCallback(
    (fromIdx: number, insertIdx: number) => {
      const len = activePlaylist.trackIds.length;
      if (fromIdx < 0 || fromIdx >= len) return;
      const clamped = Math.max(0, Math.min(len, insertIdx));
      const target = clamped > fromIdx ? clamped - 1 : clamped;
      if (target === fromIdx) return;
      setPlaylists((prev) =>
        prev.map((pl) => {
          if (pl.id !== activePlaylistId) return pl;
          if (fromIdx < 0 || fromIdx >= pl.trackIds.length) return pl;
          const tIdx = Math.min(pl.trackIds.length - 1, target);
          const next = pl.trackIds.slice();
          const [moved] = next.splice(fromIdx, 1);
          next.splice(tIdx, 0, moved);
          return { ...pl, trackIds: next };
        }),
      );
      setPlayback((pb) => {
        if (pb.currentPlaylistId !== activePlaylistId || pb.currentPlaylistIndex === null) return pb;
        const cur = pb.currentPlaylistIndex;
        if (cur === fromIdx) return { ...pb, currentPlaylistIndex: target };
        if (fromIdx < cur && cur <= target) return { ...pb, currentPlaylistIndex: cur - 1 };
        if (target <= cur && cur < fromIdx) return { ...pb, currentPlaylistIndex: cur + 1 };
        return pb;
      });
    },
    [activePlaylistId, activePlaylist.trackIds.length],
  );

  // Playback actions (all side effects kept outside React state updaters)
  const playTrack = useCallback(
    (trackId: string, playlistCtx?: { playlistId: string; index: number } | null) => {
      const { tracks: curTracks, playback: curPb } = stateRef.current;
      const tr = curTracks[trackId];
      if (!tr) return;
      if (curPb.currentTrackId !== trackId) {
        requestedWaveformIdRef.current = null;
      }
      setPlayback((p) => ({
        ...p,
        currentTrackId: trackId,
        currentPlaylistId: playlistCtx ? playlistCtx.playlistId : null,
        currentPlaylistIndex: playlistCtx ? playlistCtx.index : null,
        isPlaying: true,
        positionSec: 0,
        durationSec: tr.durationSec || 0,
        waveformPeaks: p.currentTrackId === trackId ? p.waveformPeaks : null,
      }));
      void backend.loadTrack(tr.path);
      void backend.setVolume(linearToDb(curPb.volume), curPb.muted);
    },
    [],
  );

  const replaceAndPlay = useCallback(
    (trackIds: string[], startIndex = 0) => {
      if (trackIds.length === 0) return;
      const targetPlId = stateRef.current.activePlaylistId;
      setPlaylists((prev) =>
        prev.map((pl) => (pl.id === targetPlId ? { ...pl, trackIds: [...trackIds] } : pl)),
      );
      const clampedIdx = Math.max(0, Math.min(trackIds.length - 1, startIndex));
      playTrack(trackIds[clampedIdx], { playlistId: targetPlId, index: clampedIdx });
    },
    [playTrack],
  );

  const togglePlayPause = useCallback(() => {
    const { playback: curPb, activePlaylist: curPl } = stateRef.current;
    if (!curPb.currentTrackId) {
      if (curPl.trackIds.length > 0) {
        playTrack(curPl.trackIds[0], { playlistId: curPl.id, index: 0 });
      }
      return;
    }
    const next = !curPb.isPlaying;
    setPlayback((p) => ({ ...p, isPlaying: next }));
    void backend.playPause(next);
  }, [playTrack]);

  const stepTrack = useCallback(
    (dir: 1 | -1) => {
      const { activePlaylist: activePl, playlists: curPlaylists, playback: curPb } = stateRef.current;
      const pl = resolvePlayingPlaylist(curPlaylists, activePl, curPb.currentPlaylistId);
      const nextIdx = pickNextPlaylistIndex(pl, curPb, dir);
      if (nextIdx === null) return;
      setSlideDirHint({ dir, at: Date.now() });
      playTrack(pl.trackIds[nextIdx], { playlistId: pl.id, index: nextIdx });
    },
    [playTrack],
  );

  const seekTo = useCallback((posSec: number) => {
    const duration = stateRef.current.playback.durationSec || 0;
    const clamped = Math.max(0, Math.min(duration, posSec));
    setPlayback((p) => ({ ...p, positionSec: clamped }));
    void backend.seek(clamped);
  }, []);

  const setVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    setPlayback((p) => ({ ...p, volume: clamped, muted: false }));
    void backend.setVolume(linearToDb(clamped), false);
  }, []);

  const toggleMute = useCallback(() => {
    const curPb = stateRef.current.playback;
    const nextMuted = !curPb.muted;
    setPlayback((p) => ({ ...p, muted: nextMuted }));
    void backend.setVolume(linearToDb(curPb.volume), nextMuted);
  }, []);

  const cyclePlaybackMode = useCallback(() => {
    setPlayback((p) => {
      const next: PlaybackMode =
        p.mode === "sequential" ? "repeat_one" : p.mode === "repeat_one" ? "shuffle" : "sequential";
      return { ...p, mode: next };
    });
  }, []);

  // Load lyrics lazily (single source of truth; ref-guarded so state updates never cancel in-flight fetches)
  useEffect(() => {
    if (!currentTrack) {
      requestedLyricsIdRef.current = null;
      setLyricsState({ trackId: null, lines: [] });
      return;
    }
    if (!zoetropeOpen) return;
    const tid = currentTrack.id;
    if (requestedLyricsIdRef.current === tid) return;
    requestedLyricsIdRef.current = tid;

    let cancelled = false;
    let settled = false;
    setLyricsState({ trackId: tid, lines: [] });
    void backend.getLyrics(currentTrack.path).then((lines) => {
      settled = true;
      if (!cancelled) {
        setLyricsState({ trackId: tid, lines: lines ?? [] });
      }
    });
    return () => {
      cancelled = true;
      if (!settled && requestedLyricsIdRef.current === tid) {
        requestedLyricsIdRef.current = null;
      }
    };
  }, [zoetropeOpen, currentTrack?.id, currentTrack?.path]);

  // Re-hydrate asset URLs for persisted tracks & background image after restart
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void (async () => {
      if (settings.bgImagePath && !settings.bgImageUrl) {
        const bgUrl = await toAssetUrl(settings.bgImagePath);
        if (!cancelled && bgUrl) {
          setSettings((s) => ({ ...s, bgImageUrl: bgUrl }));
        }
      }
      const updates: Record<string, string> = {};
      for (const tr of Object.values(tracks)) {
        if (tr.coverPath && (!tr.coverUrl || tr.coverUrl.startsWith("asset:"))) {
          const url = await toAssetUrl(tr.coverPath);
          if (url && url !== tr.coverUrl) updates[tr.id] = url;
        }
      }
      if (!cancelled && Object.keys(updates).length > 0) {
        setTracks((prev) => {
          const next = { ...prev };
          for (const [id, coverUrl] of Object.entries(updates)) {
            if (next[id]) next[id] = { ...next[id], coverUrl };
          }
          return next;
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync initial volume & subscribe to live libmpv backend events
  useEffect(() => {
    if (!isTauri()) return;
    void backend.setVolume(linearToDb(initial.volume), false);
    void backend.playerStatus().then((st) => {
      if (st && !st.available) console.error("[libmpv unavailable]", st.error);
      else if (st?.loadedFrom) console.info("[libmpv loaded]", st.loadedFrom);
    });

    let disposed = false;
    const unsubs: Array<() => void> = [];
    const register = async <T,>(name: string, handler: (payload: T) => void) => {
      const fn = await listenEvent<T>(name, handler);
      if (disposed) fn();
      else unsubs.push(fn);
    };

    void (async () => {
      await register<{ positionSec: number }>("player://position", (ev) => {
        setPlayback((p) => ({ ...p, positionSec: ev.positionSec }));
      });
      await register<{ durationSec: number }>("player://duration", (ev) => {
        setPlayback((p) => ({ ...p, durationSec: ev.durationSec }));
      });
      await register<{ isPlaying: boolean }>("player://state", (ev) => {
        setPlayback((p) => ({ ...p, isPlaying: ev.isPlaying }));
      });
      await register<{ message: string }>("player://error", (ev) => {
        console.error("[player error]", ev.message);
        setPlayback((p) => ({ ...p, isPlaying: false }));
      });
      await register<{ reason: string }>("player://ended", () => {
        const { activePlaylist: activePl, playlists: curPlaylists, tracks: trMap, playback: pb } =
          stateRef.current;
        const pl = resolvePlayingPlaylist(curPlaylists, activePl, pb.currentPlaylistId);
        if (pl.trackIds.length === 0) {
          setPlayback((p) => ({ ...p, isPlaying: false, positionSec: 0 }));
          return;
        }
        if (pb.mode === "repeat_one" && pb.currentTrackId && trMap[pb.currentTrackId]) {
          const tr = trMap[pb.currentTrackId];
          setPlayback((p) => ({ ...p, positionSec: 0, isPlaying: true }));
          void backend.loadTrack(tr.path);
          return;
        }
        const nextIdx = pickNextPlaylistIndex(pl, pb, 1);
        if (nextIdx === null) return;
        const nextId = pl.trackIds[nextIdx];
        if (trMap[nextId]) {
          setSlideDirHint({ dir: 1, at: Date.now() });
          playTrack(nextId, { playlistId: pl.id, index: nextIdx });
        }
      });
    })();
    return () => {
      disposed = true;
      for (const fn of unsubs) fn();
      unsubs.length = 0;
    };
  }, [initial.volume, playTrack]);

  // Single source of truth for fetching waveform peaks (avoids duplicate parallel decodes)
  useEffect(() => {
    if (!settings.waveformEnabled || !currentTrack) {
      if (!currentTrack) requestedWaveformIdRef.current = null;
      return;
    }
    const id = currentTrack.id;
    if (requestedWaveformIdRef.current === id) return;
    requestedWaveformIdRef.current = id;

    let cancelled = false;
    let settled = false;
    void backend.getWaveform(currentTrack.path).then((peaks) => {
      settled = true;
      if (!cancelled && peaks) {
        setPlayback((p) => (p.currentTrackId === id ? { ...p, waveformPeaks: peaks } : p));
      }
    });
    return () => {
      cancelled = true;
      if (!settled && requestedWaveformIdRef.current === id) {
        requestedWaveformIdRef.current = null;
      }
    };
  }, [settings.waveformEnabled, currentTrack?.id, currentTrack?.path]);

  return {
    settings,
    tracks,
    folders,
    singleTrackIds,
    favoriteTrackIds,
    favoriteFolderIds,
    playlists,
    activePlaylist,
    activePlaylistId,
    expandedFolderIds,
    favoritesExpanded,
    singlesExpanded,
    searchQuery,
    zoetropeOpen,
    lyrics: lyricsState.trackId === currentTrack?.id ? lyricsState.lines : [],
    lyricsTrackId: lyricsState.trackId,
    slideDirHint,
    playback,
    currentTrack,
    setActivePlaylistId,
    setFavoritesExpanded,
    setSinglesExpanded,
    setSearchQuery,
    setZoetropeOpen,
    toggleTheme,
    setAccent,
    chooseBackgroundImage,
    clearBackgroundImage,
    setBgOpacity,
    setBgBlur,
    toggleWaveform,
    setPlaylistViewMode,
    setRowWidth,
    setRowHeight,
    toggleTag,
    setAllTags,
    resetTags,
    setUiScale,
    setLang,
    setSidebarWidth,
    setSidebarCollapsed,
    toggleFolderExpanded,
    toggleFavoriteTrack,
    toggleFavoriteFolder,
    removeFolder,
    removeSingleTrack,
    removeTrackFromFolder,
    ingestPaths,
    refreshLibrary,
    importFolders,
    importFiles,
    createPlaylist,
    renamePlaylist,
    deletePlaylist,
    appendToPlaylist,
    appendToActivePlaylist,
    dedupePlaylist,
    removeFromActivePlaylist,
    reorderActivePlaylist,
    playTrack,
    replaceAndPlay,
    togglePlayPause,
    stepTrack,
    seekTo,
    setVolume,
    toggleMute,
    cyclePlaybackMode,
  };
}

export type ZeotropeStore = ReturnType<typeof useZeotropeStore>;
