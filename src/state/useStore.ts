/**
 * @file Central React state store for Kapok.
 *
 * Manages library collections, playlists, settings, theme/scale synchronization, atomic local
 * file persistence (`state.json` in Tauri with `localStorage` migration/fallback), playback
 * resume, single-instance external open-with paths, tray events, live `libmpv` subscriptions,
 * and lazy waveform/lyrics loading.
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
  pickLyricsDialog,
  toAssetUrl,
} from "../lib/tauri";
import { linearToDb } from "../lib/format";
import { t, type Lang } from "../theme/i18n";
import {
  DEFAULT_TRACK_TAGS,
  TAG_KEYS,
  type AccentId,
  type AppSettings,
  type Collection,
  type FolderGroup,
  type LyricLine,
  type PlaybackMode,
  type PlaybackState,
  type Playlist,
  type PlaylistViewMode,
  type ResumeState,
  type RowHeightMode,
  type RowWidthMode,
  type Track,
  type TrackTagKey,
  type TrackTagUpdate,
  type UiScale,
} from "../types/player";
import {
  MAX_COLLECTION_DEPTH,
  STORAGE_KEY,
  buildFolderGroup,
  collectAllFolderIds,
  collectFolderTrackIds,
  collectReferencedTrackIds,
  collectRemovedFolderIds,
  flattenCollections,
  indexFoldersByPath,
  loadInitialState,
  makeId,
  normalizePathKey,
  parsePersistedState,
  pickNextPlaylistIndex,
  pruneStringRecord,
  pruneTrackRecord,
  removeFolderInTree,
  removeTrackInTree,
  resolvePlayingPlaylist,
  stepShuffleSession,
  stripTransientTrackUrls,
  type PersistedState,
  type ShuffleSession,
} from "./libraryState";

export interface ToastNotice {
  id: number;
  message: string;
  kind: "info" | "error";
}

export { collectFolderTrackIds, flattenCollections, MAX_COLLECTION_DEPTH };

export function usePlayerStore() {
  const initial = useMemo(() => loadInitialState(), []);
  const [settings, setSettings] = useState<AppSettings>(initial.settings);
  const [tracks, setTracks] = useState<Record<string, Track>>(initial.tracks);
  const [folders, setFolders] = useState<FolderGroup[]>(initial.folders);
  const [singleTrackIds, setSingleTrackIds] = useState<string[]>(initial.singleTrackIds);
  const [favoriteTrackIds, setFavoriteTrackIds] = useState<string[]>(initial.favoriteTrackIds);
  const [favoriteFolderIds, setFavoriteFolderIds] = useState<string[]>(initial.favoriteFolderIds);
  const [playlists, setPlaylists] = useState<Playlist[]>(initial.playlists);
  const [activePlaylistId, setActivePlaylistId] = useState<string>(initial.activePlaylistId);
  const [customLyrics, setCustomLyrics] = useState<Record<string, string>>(initial.customLyrics ?? {});
  const [trackTags, setTrackTags] = useState<Record<string, string[]>>(initial.trackTags ?? {});
  const [tagOrder, setTagOrder] = useState<string[]>(initial.tagOrder ?? []);
  const [collections, setCollections] = useState<Collection[]>(initial.collections ?? []);
  const [activeTagFilter, setActiveTagFilter] = useState<string | null>(null);
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(() => new Set());
  const [favoritesExpanded, setFavoritesExpanded] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [toast, setToast] = useState<ToastNotice | null>(null);
  const [lyricsState, setLyricsState] = useState<{ trackId: string | null; lines: LyricLine[] }>({
    trackId: null,
    lines: [],
  });
  const [lyricsVersion, setLyricsVersion] = useState(0);
  const [customCssVersion, setCustomCssVersion] = useState(0);
  const [slideDirHint, setSlideDirHint] = useState<{ dir: 1 | -1; at: number }>({ dir: 1, at: 0 });

  const [playback, setPlayback] = useState<PlaybackState>(() => {
    const res = initial.resume;
    const tr = res ? initial.tracks[res.trackId] : undefined;
    return {
      currentTrackId: tr ? tr.id : null,
      currentPlaylistId: tr ? (res?.playlistId ?? null) : null,
      currentPlaylistIndex: tr ? (res?.playlistIndex ?? null) : null,
      isPlaying: false,
      positionSec: tr ? (res?.positionSec ?? 0) : 0,
      durationSec: tr ? tr.durationSec || 0 : 0,
      volume: initial.volume,
      muted: false,
      mode: initial.mode,
      waveformPeaks: null,
    };
  });

  const lastCloseTabRef = useRef(0);
  const themeAnimTimerRef = useRef<number | null>(null);
  const isFirstThemeRef = useRef(true);
  const persistTimerRef = useRef<number | null>(null);
  const resumeTimerRef = useRef<number | null>(null);
  const lastPersistTsRef = useRef(0);
  const lastPosSaveRef = useRef(0);
  const hydratedRef = useRef(!isTauri());
  const pendingResumeTrackIdRef = useRef<string | null>(initial.resume?.trackId ?? null);
  const delayedPlayTimerRef = useRef<number | null>(null);
  const lastWatchedKeyRef = useRef<string>("");
  const refreshingRef = useRef(false);
  const refreshQueuedRef = useRef(false);
  const shuffleSessionRef = useRef<ShuffleSession | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const requestedWaveformIdRef = useRef<string | null>(null);
  const requestedLyricsIdRef = useRef<string | null>(null);
  const loadRequestSeqRef = useRef(0);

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
    favoriteTrackIds,
    favoriteFolderIds,
    playlists,
    activePlaylist,
    activePlaylistId,
    customLyrics,
    trackTags,
    tagOrder,
    collections,
    playback,
    nowPlayingOpen,
  });
  stateRef.current = {
    settings,
    tracks,
    folders,
    singleTrackIds,
    favoriteTrackIds,
    favoriteFolderIds,
    playlists,
    activePlaylist,
    activePlaylistId,
    customLyrics,
    trackTags,
    tagOrder,
    collections,
    playback,
    nowPlayingOpen,
  };

  const showToast = useCallback((message: string, kind: "info" | "error" = "info") => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), message, kind });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  // Loads a track while surfacing backend failures (for example libmpv unavailable) instead of
  // leaving the optimistic `isPlaying: true` state silently stuck.
  const loadTrackWithFeedback = useCallback(
    async (path: string, startSec: number, paused: boolean): Promise<boolean> => {
      const requestSeq = ++loadRequestSeqRef.current;
      const result = await backend.loadTrack(path, startSec, paused);
      if (result.ok) return true;
      // A newer load request superseded this one; its result is authoritative.
      if (requestSeq !== loadRequestSeqRef.current) return false;
      console.error("[player load failed]", result.error);
      setPlayback((p) => ({ ...p, isPlaying: false }));
      showToast(t(stateRef.current.settings.lang, "toastPlayError"), "error");
      return false;
    },
    [showToast],
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  const nextPersistTs = useCallback(() => {
    const ts = Math.max(lastPersistTsRef.current + 1, Date.now());
    lastPersistTsRef.current = ts;
    return ts;
  }, []);

  const buildResumeSnapshot = useCallback((): ResumeState | null => {
    const cur = stateRef.current;
    const curTr = cur.playback.currentTrackId ? cur.tracks[cur.playback.currentTrackId] : undefined;
    if (!curTr) return null;
    return {
      trackId: curTr.id,
      playlistId: cur.playback.currentPlaylistId,
      playlistIndex: cur.playback.currentPlaylistIndex,
      positionSec: Math.max(0, cur.playback.positionSec || 0),
    };
  }, []);

  const buildPersistSnapshot = useCallback((): PersistedState => {
    const cur = stateRef.current;
    const { bgImageUrl: _omitBgUrl, ...persistableSettings } = cur.settings;
    return {
      settings: persistableSettings,
      tracks: stripTransientTrackUrls(cur.tracks),
      folders: cur.folders,
      singleTrackIds: cur.singleTrackIds,
      favoriteTrackIds: cur.favoriteTrackIds,
      favoriteFolderIds: cur.favoriteFolderIds,
      playlists: cur.playlists,
      activePlaylistId: cur.activePlaylistId,
      volume: cur.playback.volume,
      mode: cur.playback.mode,
      resume: buildResumeSnapshot(),
      customLyrics: cur.customLyrics,
      trackTags: cur.trackTags,
      tagOrder: cur.tagOrder,
      collections: (function stripCols(list: Collection[]): Collection[] {
        return list.map(({ coverUrl: _omit, children, ...rest }) => ({
          ...rest,
          ...(children && children.length > 0 ? { children: stripCols(children) } : {}),
        }));
      })(cur.collections),
      savedAt: nextPersistTs(),
    };
  }, [buildResumeSnapshot, nextPersistTs]);

  const flushPersist = useCallback(async () => {
    if (persistTimerRef.current) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    if (resumeTimerRef.current) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    if (!hydratedRef.current) return;
    const snapshot = buildPersistSnapshot();
    const json = JSON.stringify(snapshot);
    if (isTauri()) {
      await backend.saveAppState(json);
    } else {
      try {
        localStorage.setItem(STORAGE_KEY, json);
      } catch {
        // Ignore browser preview quota errors
      }
    }
  }, [buildPersistSnapshot]);

  const flushResume = useCallback(async () => {
    if (resumeTimerRef.current) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    if (!hydratedRef.current) return;
    if (isTauri()) {
      const payload = JSON.stringify({
        resume: buildResumeSnapshot(),
        savedAt: nextPersistTs(),
      });
      await backend.saveResumeState(payload);
    } else {
      await flushPersist();
    }
  }, [buildResumeSnapshot, nextPersistTs, flushPersist]);

  const schedulePersist = useCallback(
    (delayMs = 300) => {
      if (!hydratedRef.current) return;
      if (persistTimerRef.current) window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = window.setTimeout(() => {
        void flushPersist();
      }, delayMs);
    },
    [flushPersist],
  );

  const scheduleResumePersist = useCallback(
    (delayMs = 300) => {
      if (!hydratedRef.current) return;
      if (resumeTimerRef.current) window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = window.setTimeout(() => {
        void flushResume();
      }, delayMs);
    },
    [flushResume],
  );

  // Sync theme & accent onto <html> with a gentle 1.5s cross-fade (works even if Windows reduced-motion is ON)
  useEffect(() => {
    if (isTauri()) {
      void backend.setThemeIcon(settings.theme);
    }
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

  // Clear pending animation and delayed-play timers on unmount
  useEffect(() => {
    return () => {
      if (themeAnimTimerRef.current) {
        window.clearTimeout(themeAnimTimerRef.current);
        themeAnimTimerRef.current = null;
      }
      if (delayedPlayTimerRef.current !== null) {
        window.clearTimeout(delayedPlayTimerRef.current);
        delayedPlayTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    document.documentElement.style.setProperty("--ui-scale", String(settings.uiScale));
    document.documentElement.lang = settings.lang === "zh" ? "zh-CN" : "en";
  }, [settings.uiScale, settings.lang]);

  // Inject or remove user custom.css stylesheet
  useEffect(() => {
    const STYLE_ID = "kapok-custom-css";
    if (!settings.customCssEnabled || !isTauri()) {
      document.getElementById(STYLE_ID)?.remove();
      return;
    }
    let cancelled = false;
    void backend.readCustomCss().then((css) => {
      if (cancelled) return;
      let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
      if (!el) {
        el = document.createElement("style");
        el.id = STYLE_ID;
        document.head.appendChild(el);
      }
      el.textContent = css ?? "";
    });
    return () => {
      cancelled = true;
    };
  }, [settings.customCssEnabled, customCssVersion]);

  useEffect(() => {
    if (!isTauri() || !hydratedRef.current) return;
    void backend.setCloseToTray(settings.closeToTray);
  }, [settings.closeToTray]);

  useEffect(() => {
    if (!isTauri() || !hydratedRef.current) return;
    void backend.setTrayLang(settings.lang);
  }, [settings.lang]);

  // Keep native window title & system tray tooltip synced with active track
  useEffect(() => {
    const label =
      playback.isPlaying && currentTrack
        ? currentTrack.artist
          ? `${currentTrack.title} - ${currentTrack.artist} · Kapok`
          : `${currentTrack.title} · Kapok`
        : "Kapok";
    document.title = label;
    if (isTauri()) {
      void backend.setNowPlayingTitle(label === "Kapok" ? null : label);
    }
  }, [playback.isPlaying, currentTrack?.id, currentTrack?.title, currentTrack?.artist]);

  // Persist application state (debounced; strips transient asset URLs)
  useEffect(() => {
    schedulePersist(300);
  }, [
    settings,
    tracks,
    folders,
    singleTrackIds,
    favoriteTrackIds,
    favoriteFolderIds,
    playlists,
    activePlaylistId,
    customLyrics,
    trackTags,
    tagOrder,
    collections,
    playback.volume,
    playback.mode,
    playback.currentTrackId,
    playback.currentPlaylistId,
    playback.currentPlaylistIndex,
    playback.isPlaying,
    schedulePersist,
  ]);

  // Periodically snapshot lightweight playback resume timestamp while playing (throttled ~5s)
  // without re-serializing the full music library into state.json.
  useEffect(() => {
    if (!hydratedRef.current || !playback.isPlaying || !playback.currentTrackId) return;
    const now = Date.now();
    if (now - lastPosSaveRef.current < 5000) return;
    lastPosSaveRef.current = now;
    void flushResume();
  }, [playback.isPlaying, playback.currentTrackId, playback.positionSec, flushResume]);

  // Flush any pending persistence snapshot on page unload / close
  useEffect(() => {
    const onUnload = () => {
      void flushPersist();
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("pagehide", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("pagehide", onUnload);
      void flushPersist();
    };
  }, [flushPersist]);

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
  const setWindowOpacity = useCallback(
    (windowOpacity: number) =>
      setSettings((s) => ({
        ...s,
        windowOpacity: Math.max(60, Math.min(100, Math.round(windowOpacity))),
      })),
    [],
  );
  const toggleWaveform = useCallback(
    () => setSettings((s) => ({ ...s, waveformEnabled: !s.waveformEnabled })),
    [],
  );
  const toggleShowCustomTags = useCallback(
    () => setSettings((s) => ({ ...s, showCustomTags: !s.showCustomTags })),
    [],
  );
  const toggleCustomCss = useCallback(
    () => setSettings((s) => ({ ...s, customCssEnabled: !s.customCssEnabled })),
    [],
  );
  const openCustomCssFile = useCallback(async () => {
    if (!isTauri()) return;
    await backend.openCustomCss();
  }, []);
  const reloadCustomCss = useCallback(() => {
    setCustomCssVersion((v) => v + 1);
  }, []);
  const toggleCloseToTray = useCallback(
    () => setSettings((s) => ({ ...s, closeToTray: !s.closeToTray })),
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
      setCustomLyrics((prev) => pruneStringRecord(prev, keepTracks));
      setTrackTags((prev) => {
        let changed = false;
        const next: Record<string, string[]> = {};
        for (const [id, tags] of Object.entries(prev)) {
          if (keepTracks.has(id)) next[id] = tags;
          else changed = true;
        }
        return changed ? next : prev;
      });
      setCollections((prev) => {
        let changed = false;
        const pruneCols = (list: Collection[]): Collection[] =>
          list.map((col) => {
            const filtered = col.trackIds.filter((id) => keepTracks.has(id));
            const nextKids = col.children ? pruneCols(col.children) : undefined;
            const kidsChanged = nextKids !== col.children;
            if (filtered.length === col.trackIds.length && !kidsChanged) return col;
            changed = true;
            return {
              ...col,
              trackIds: filtered,
              ...(nextKids ? { children: nextKids } : {}),
            };
          });
        const next = pruneCols(prev);
        return changed ? next : prev;
      });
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
  const ingestPaths = useCallback(
    async (
      paths: string[],
      asSingles = false,
      autoPlayFirst = false,
    ): Promise<void> => {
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
      stateRef.current.tracks = { ...stateRef.current.tracks, ...newTracks };
      setTracks((prev) => ({ ...prev, ...newTracks }));

      const trees = result.folderTrees ?? [];
      if (asSingles || trees.length === 0) {
        const nextSingles = Array.from(new Set([...stateRef.current.singleTrackIds, ...ids]));
        stateRef.current.singleTrackIds = nextSingles;
        setSingleTrackIds(nextSingles);
      } else {
        const existingByPath = new Map<string, FolderGroup>();
        indexFoldersByPath(stateRef.current.folders, existingByPath);
        const groups = trees.map((dto) => buildFolderGroup(dto, existingByPath));
        const treeTrackIds = new Set<string>();
        for (const g of groups) {
          for (const tid of collectFolderTrackIds(g)) treeTrackIds.add(tid);
        }

        const nextFolders = stateRef.current.folders.slice();
        for (const g of groups) {
          const gKey = normalizePathKey(g.path);
          const idx = nextFolders.findIndex((f) => normalizePathKey(f.path) === gKey);
          if (idx >= 0) nextFolders[idx] = g;
          else nextFolders.push(g);
        }
        stateRef.current.folders = nextFolders;
        setFolders(nextFolders);

        const looseIds = ids.filter((id) => !treeTrackIds.has(id));
        if (looseIds.length > 0) {
          const nextSingles = Array.from(new Set([...stateRef.current.singleTrackIds, ...looseIds]));
          stateRef.current.singleTrackIds = nextSingles;
          setSingleTrackIds(nextSingles);
        }
      }

      const targetPlaylistId = stateRef.current.activePlaylistId;
      const currentTarget = stateRef.current.playlists.find((p) => p.id === targetPlaylistId);
      const startIndex = currentTarget ? currentTarget.trackIds.length : 0;
      stateRef.current.playlists = stateRef.current.playlists.map((pl) =>
        pl.id === targetPlaylistId ? { ...pl, trackIds: [...pl.trackIds, ...ids] } : pl,
      );
      setPlaylists((prev) =>
        prev.map((pl) =>
          pl.id === targetPlaylistId ? { ...pl, trackIds: [...pl.trackIds, ...ids] } : pl,
        ),
      );

      if (autoPlayFirst && ids.length > 0) {
        const firstTrack = newTracks[ids[0]];
        if (firstTrack) {
          const curPb = stateRef.current.playback;
          pendingResumeTrackIdRef.current = null;
          requestedWaveformIdRef.current = null;
          const nextPb: PlaybackState = {
            ...curPb,
            currentTrackId: firstTrack.id,
            currentPlaylistId: targetPlaylistId,
            currentPlaylistIndex: startIndex,
            isPlaying: true,
            positionSec: 0,
            durationSec: firstTrack.durationSec || 0,
            waveformPeaks: curPb.currentTrackId === firstTrack.id ? curPb.waveformPeaks : null,
          };
          stateRef.current.playback = nextPb;
          setPlayback(nextPb);
          void loadTrackWithFeedback(firstTrack.path, 0, false);
          void backend.setVolume(linearToDb(curPb.volume), curPb.muted);
        }
      }
    },
    [loadTrackWithFeedback],
  );

  const refreshLibrary = useCallback(async () => {
    if (!isTauri()) return;
    if (refreshingRef.current) {
      refreshQueuedRef.current = true;
      return;
    }
    refreshingRef.current = true;
    try {
      const {
        folders: snapFolders,
        singleTrackIds: snapSingles,
        tracks: snapTracks,
      } = stateRef.current;

      const scannedFolderKeys = new Set(snapFolders.map((f) => normalizePathKey(f.path)));
      const scannedSingleSet = new Set(snapSingles);
      const folderPaths = snapFolders.map((f) => f.path);
      const singlePaths = snapSingles
        .map((id) => snapTracks[id]?.path)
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

      // Merge against the latest state so folders/singles added or removed while scanning
      // (including cold-start CLI open-with imports) are never clobbered.
      const latest = stateRef.current;
      const existingByPath = new Map<string, FolderGroup>();
      indexFoldersByPath(latest.folders, existingByPath);
      let nextFolders = latest.folders;
      if (folderPaths.length > 0 && folderScan !== null) {
        const scannedByPath = new Map(
          (folderScan.folderTrees ?? []).map((dto) => [normalizePathKey(dto.path), dto]),
        );
        nextFolders = latest.folders.map((orig) => {
          const key = normalizePathKey(orig.path);
          if (!scannedFolderKeys.has(key)) return orig;
          const dto = scannedByPath.get(key);
          return dto
            ? buildFolderGroup(dto, existingByPath)
            : { ...orig, trackIds: [], subfolders: undefined };
        });
      }

      let nextSingles = latest.singleTrackIds;
      if (singlePaths.length > 0 && singleScan !== null) {
        const aliveScanned = new Set(singleScan.tracks.map((tr) => tr.id));
        nextSingles = latest.singleTrackIds.filter(
          (id) => !scannedSingleSet.has(id) || aliveScanned.has(id),
        );
      }

      const validFolderIds = new Set<string>();
      collectAllFolderIds(nextFolders, validFolderIds);
      const aliveLibraryIds = collectReferencedTrackIds(nextFolders, nextSingles, [], null);

      let playlistsChanged = false;
      const nextPlaylists = latest.playlists.map((pl) => {
        const filtered = pl.trackIds.filter((id) => aliveLibraryIds.has(id));
        if (filtered.length !== pl.trackIds.length) {
          playlistsChanged = true;
          return { ...pl, trackIds: filtered };
        }
        return pl;
      });

      const pruneColTree = (list: Collection[]): { list: Collection[]; changed: boolean } => {
        let changed = false;
        const out = list.map((col) => {
          const filtered = col.trackIds.filter((id) => aliveLibraryIds.has(id));
          const kids = col.children ? pruneColTree(col.children) : null;
          if (filtered.length !== col.trackIds.length || kids?.changed) {
            changed = true;
            return {
              ...col,
              trackIds: filtered,
              ...(kids ? { children: kids.list } : {}),
            };
          }
          return col;
        });
        return { list: changed ? out : list, changed };
      };

      requestedLyricsIdRef.current = null;
      stateRef.current.folders = nextFolders;
      stateRef.current.singleTrackIds = nextSingles;
      setFolders(nextFolders);
      setSingleTrackIds(nextSingles);
      if (playlistsChanged) {
        stateRef.current.playlists = nextPlaylists;
        setPlaylists(nextPlaylists);
      }
      setCollections((prev) => {
        const res = pruneColTree(prev);
        return res.changed ? res.list : prev;
      });
      setFavoriteFolderIds((prev) => prev.filter((id) => validFolderIds.has(id)));
      setTracks((prev) => pruneTrackRecord({ ...prev, ...refreshedTracks }, aliveLibraryIds));
      setFavoriteTrackIds((prev) => prev.filter((id) => aliveLibraryIds.has(id)));
      setCustomLyrics((prev) => pruneStringRecord(prev, aliveLibraryIds));
      setTrackTags((prev) => {
        let changed = false;
        const next: Record<string, string[]> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (aliveLibraryIds.has(k)) next[k] = v;
          else changed = true;
        }
        return changed ? next : prev;
      });
      if (latest.playback.currentTrackId && !aliveLibraryIds.has(latest.playback.currentTrackId)) {
        if (latest.playback.isPlaying) {
          void backend.playPause(false);
        }
        setPlayback((p) => ({
          ...p,
          currentTrackId: null,
          currentPlaylistIndex: null,
          isPlaying: false,
          positionSec: 0,
          durationSec: 0,
          waveformPeaks: null,
        }));
      }
    } finally {
      refreshingRef.current = false;
      if (refreshQueuedRef.current) {
        refreshQueuedRef.current = false;
        void refreshLibrary();
      }
    }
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

  const reorderPlaylists = useCallback((fromIdx: number, insertIdx: number) => {
    setPlaylists((prev) => {
      const len = prev.length;
      if (fromIdx < 0 || fromIdx >= len) return prev;
      const clamped = Math.max(0, Math.min(len, insertIdx));
      const target = clamped > fromIdx ? clamped - 1 : clamped;
      if (target === fromIdx) return prev;
      const next = prev.slice();
      const [moved] = next.splice(fromIdx, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }, []);

  const clearPlaylist = useCallback(
    (playlistId?: string) => {
      const {
        playlists: curPlaylists,
        activePlaylistId: curActiveId,
        folders: curFolders,
        singleTrackIds: curSingles,
        playback: curPb,
      } = stateRef.current;
      const targetId = playlistId ?? curActiveId;
      const targetPl = curPlaylists.find((p) => p.id === targetId);
      if (!targetPl || targetPl.trackIds.length === 0) return;

      shuffleSessionRef.current = null;
      const next = curPlaylists.map((pl) => (pl.id === targetId ? { ...pl, trackIds: [] } : pl));
      setPlaylists(next);
      if (curPb.currentPlaylistId === targetId) {
        setPlayback((pb) => ({ ...pb, currentPlaylistIndex: null }));
      }
      pruneOrphans(curFolders, curSingles, next);
    },
    [pruneOrphans],
  );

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

      shuffleSessionRef.current = null;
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
      shuffleSessionRef.current = null;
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
      shuffleSessionRef.current = null;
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
  const playTrackInternal = useCallback(
    (
      trackId: string,
      playlistCtx?: { playlistId: string; index: number } | null,
      preserveShuffle = false,
      options?: { autoplay?: boolean; delayMs?: number },
    ) => {
      const { tracks: curTracks, playback: curPb } = stateRef.current;
      const tr = curTracks[trackId];
      if (!tr) return;
      if (delayedPlayTimerRef.current !== null) {
        window.clearTimeout(delayedPlayTimerRef.current);
        delayedPlayTimerRef.current = null;
      }
      if (!preserveShuffle) shuffleSessionRef.current = null;
      if (curPb.currentTrackId !== trackId) {
        requestedWaveformIdRef.current = null;
      }

      const autoplay = options?.autoplay ?? true;
      const delayMs = options?.delayMs ?? 0;

      if (!autoplay) {
        pendingResumeTrackIdRef.current = trackId;
        setPlayback((p) => ({
          ...p,
          currentTrackId: trackId,
          currentPlaylistId: playlistCtx ? playlistCtx.playlistId : null,
          currentPlaylistIndex: playlistCtx ? playlistCtx.index : null,
          isPlaying: false,
          positionSec: 0,
          durationSec: tr.durationSec || 0,
          waveformPeaks: p.currentTrackId === trackId ? p.waveformPeaks : null,
        }));
        return;
      }

      if (delayMs > 0) {
        if (curPb.isPlaying && pendingResumeTrackIdRef.current === null) {
          void backend.playPause(false);
        }
        pendingResumeTrackIdRef.current = trackId;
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
        delayedPlayTimerRef.current = window.setTimeout(() => {
          delayedPlayTimerRef.current = null;
          const latest = stateRef.current;
          if (
            latest.playback.currentTrackId !== trackId ||
            !latest.playback.isPlaying
          ) {
            return;
          }
          const latestTrack = latest.tracks[trackId];
          if (!latestTrack) return;
          pendingResumeTrackIdRef.current = null;
          void loadTrackWithFeedback(latestTrack.path, latest.playback.positionSec, false);
          void backend.setVolume(linearToDb(latest.playback.volume), latest.playback.muted);
        }, delayMs);
        return;
      }

      pendingResumeTrackIdRef.current = null;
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
      void loadTrackWithFeedback(tr.path, 0, false);
      void backend.setVolume(linearToDb(curPb.volume), curPb.muted);
    },
    [loadTrackWithFeedback],
  );

  const playTrack = useCallback(
    (trackId: string, playlistCtx?: { playlistId: string; index: number } | null) => {
      playTrackInternal(trackId, playlistCtx, false);
    },
    [playTrackInternal],
  );

  const replaceAndPlay = useCallback(
    (trackIds: string[], startIndex = 0) => {
      if (trackIds.length === 0) return;
      shuffleSessionRef.current = null;
      const targetPlId = stateRef.current.activePlaylistId;
      setPlaylists((prev) =>
        prev.map((pl) => (pl.id === targetPlId ? { ...pl, trackIds: [...trackIds] } : pl)),
      );
      const clampedIdx = Math.max(0, Math.min(trackIds.length - 1, startIndex));
      playTrackInternal(trackIds[clampedIdx], { playlistId: targetPlId, index: clampedIdx }, false);
    },
    [playTrackInternal],
  );

  const togglePlayPause = useCallback(() => {
    const { playback: curPb, activePlaylist: curPl, tracks: curTracks } = stateRef.current;
    if (!curPb.currentTrackId) {
      if (curPl.trackIds.length > 0) {
        playTrackInternal(curPl.trackIds[0], { playlistId: curPl.id, index: 0 }, false);
      }
      return;
    }
    if (delayedPlayTimerRef.current !== null) {
      window.clearTimeout(delayedPlayTimerRef.current);
      delayedPlayTimerRef.current = null;
      pendingResumeTrackIdRef.current = curPb.currentTrackId;
      setPlayback((p) => ({ ...p, isPlaying: false }));
      return;
    }
    if (pendingResumeTrackIdRef.current === curPb.currentTrackId) {
      const tr = curTracks[curPb.currentTrackId];
      pendingResumeTrackIdRef.current = null;
      if (!tr) return;
      setPlayback((p) => ({ ...p, isPlaying: true }));
      void loadTrackWithFeedback(tr.path, curPb.positionSec, false);
      void backend.setVolume(linearToDb(curPb.volume), curPb.muted);
      return;
    }
    const next = !curPb.isPlaying;
    setPlayback((p) => ({ ...p, isPlaying: next }));
    void backend.playPause(next);
  }, [loadTrackWithFeedback, playTrackInternal]);

  const advanceInPlaylist = useCallback(
    (dir: 1 | -1, manual = false) => {
      const { activePlaylist: activePl, playlists: curPlaylists, playback: curPb, tracks: trMap } =
        stateRef.current;
      const pl = resolvePlayingPlaylist(curPlaylists, activePl, curPb.currentPlaylistId);
      const ids = pl.trackIds;
      if (ids.length === 0) return false;

      let nextIdx: number | null;
      let preserveShuffle = false;
      if (curPb.mode === "shuffle" && ids.length > 1) {
        const curIdx =
          curPb.currentPlaylistId === pl.id &&
          curPb.currentPlaylistIndex !== null &&
          curPb.currentPlaylistIndex < ids.length
            ? curPb.currentPlaylistIndex
            : curPb.currentTrackId
              ? ids.indexOf(curPb.currentTrackId)
              : null;
        const stepped = stepShuffleSession(
          shuffleSessionRef.current,
          pl.id,
          ids.length,
          curIdx === -1 ? null : curIdx,
          dir,
        );
        shuffleSessionRef.current = stepped.session;
        nextIdx = stepped.nextIndex;
        preserveShuffle = true;
      } else {
        shuffleSessionRef.current = null;
        nextIdx = pickNextPlaylistIndex(pl, curPb, dir);
      }

      if (nextIdx === null) return false;
      const nextId = ids[nextIdx];
      if (!trMap[nextId]) return false;
      setSlideDirHint({ dir, at: Date.now() });
      if (manual) {
        const shouldPlay = curPb.isPlaying || delayedPlayTimerRef.current !== null;
        playTrackInternal(
          nextId,
          { playlistId: pl.id, index: nextIdx },
          preserveShuffle,
          shouldPlay ? { autoplay: true, delayMs: 750 } : { autoplay: false },
        );
      } else {
        playTrackInternal(nextId, { playlistId: pl.id, index: nextIdx }, preserveShuffle);
      }
      return true;
    },
    [playTrackInternal],
  );

  const stepTrack = useCallback(
    (dir: 1 | -1) => {
      advanceInPlaylist(dir, true);
    },
    [advanceInPlaylist],
  );

  const seekTo = useCallback(
    (posSec: number) => {
      const curPb = stateRef.current.playback;
      const duration = curPb.durationSec || 0;
      const clamped = Math.max(0, Math.min(duration, posSec));
      stateRef.current.playback = { ...curPb, positionSec: clamped };
      setPlayback((p) => ({ ...p, positionSec: clamped }));
      if (curPb.currentTrackId && pendingResumeTrackIdRef.current === curPb.currentTrackId) {
        scheduleResumePersist(150);
        return;
      }
      void backend.seek(clamped);
      scheduleResumePersist(300);
    },
    [scheduleResumePersist],
  );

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
    shuffleSessionRef.current = null;
    setPlayback((p) => {
      const next: PlaybackMode =
        p.mode === "sequential" ? "repeat_one" : p.mode === "repeat_one" ? "shuffle" : "sequential";
      return { ...p, mode: next };
    });
  }, []);

  const importLyricsForTrack = useCallback(
    async (trackId: string) => {
      if (!isTauri()) return;
      const filePath = await pickLyricsDialog();
      if (!filePath) return;
      const lines = await backend.getLyricsFromFile(filePath);
      if (!lines || lines.length === 0) {
        showToast(t(stateRef.current.settings.lang, "toastLyricsError"), "error");
        return;
      }
      setCustomLyrics((prev) => ({ ...prev, [trackId]: filePath }));
      if (stateRef.current.playback.currentTrackId === trackId) {
        requestedLyricsIdRef.current = `${trackId}|${filePath}`;
        setLyricsState({ trackId, lines });
      }
    },
    [showToast],
  );

  const clearCustomLyricsForTrack = useCallback((trackId: string) => {
    setCustomLyrics((prev) => {
      if (!(trackId in prev)) return prev;
      const next = { ...prev };
      delete next[trackId];
      return next;
    });
    if (requestedLyricsIdRef.current?.startsWith(`${trackId}|`)) {
      requestedLyricsIdRef.current = null;
    }
  }, []);

  const updateTrackTags = useCallback(
    async (
      trackId: string,
      update: TrackTagUpdate,
    ): Promise<{ ok: boolean; error?: string }> => {
      const existing = stateRef.current.tracks[trackId];
      if (!existing) return { ok: false, error: "Track not found" };
      const res = await backend.saveTrackTags(existing.path, update);
      if (!res.track) {
        return { ok: false, error: res.error ?? t(stateRef.current.settings.lang, "toastTagsError") };
      }
      const coverUrl = await toAssetUrl(res.track.coverPath);
      const updated: Track = { ...res.track, id: trackId, coverUrl };
      stateRef.current.tracks = { ...stateRef.current.tracks, [trackId]: updated };
      setTracks((prev) => ({ ...prev, [trackId]: updated }));
      if (
        requestedLyricsIdRef.current?.startsWith(`${trackId}|`) ||
        stateRef.current.playback.currentTrackId === trackId
      ) {
        requestedLyricsIdRef.current = null;
        setLyricsVersion((v) => v + 1);
      }
      schedulePersist(150);
      return { ok: true };
    },
    [schedulePersist],
  );

  const moveTrackToFolder = useCallback(
    async (trackId: string, targetFolderPath: string, asSingle = false): Promise<boolean> => {
      const existing = stateRef.current.tracks[trackId];
      if (!existing) return false;
      const curPbBefore = stateRef.current.playback;
      const wasCurrent = curPbBefore.currentTrackId === trackId;
      const wasPlaying = curPbBefore.isPlaying;
      const resumePos = curPbBefore.positionSec;
      const wasPendingResume = pendingResumeTrackIdRef.current === trackId;

      const res = await backend.moveTrackToFolder(existing.path, targetFolderPath);
      if (!res.newPath) {
        showToast(res.error ?? t(stateRef.current.settings.lang, "toastMoveError"), "error");
        return false;
      }
      const scanned = await backend.scanPaths([res.newPath]);
      const movedDto = scanned?.tracks[0];
      if (movedDto) {
        const coverUrl = await toAssetUrl(movedDto.coverPath);
        const newId = movedDto.id;
        const movedTrack: Track = { ...movedDto, coverUrl };

        const nextTracks = { ...stateRef.current.tracks, [newId]: movedTrack };
        if (newId !== trackId) delete nextTracks[trackId];
        stateRef.current.tracks = nextTracks;
        setTracks(nextTracks);

        const nextSingles = asSingle
          ? Array.from(new Set([...stateRef.current.singleTrackIds.filter((id) => id !== trackId), newId]))
          : stateRef.current.singleTrackIds.filter((id) => id !== trackId && id !== newId);
        stateRef.current.singleTrackIds = nextSingles;
        setSingleTrackIds(nextSingles);

        if (newId !== trackId) {
          const nextPlaylists = stateRef.current.playlists.map((pl) => ({
            ...pl,
            trackIds: pl.trackIds.map((id) => (id === trackId ? newId : id)),
          }));
          stateRef.current.playlists = nextPlaylists;
          setPlaylists(nextPlaylists);

          const nextFavs = Array.from(
            new Set(stateRef.current.favoriteTrackIds.map((id) => (id === trackId ? newId : id))),
          );
          stateRef.current.favoriteTrackIds = nextFavs;
          setFavoriteTrackIds(nextFavs);

          if (trackId in stateRef.current.customLyrics) {
            const nextLyrics = { ...stateRef.current.customLyrics, [newId]: stateRef.current.customLyrics[trackId] };
            delete nextLyrics[trackId];
            stateRef.current.customLyrics = nextLyrics;
            setCustomLyrics(nextLyrics);
          }

          if (wasCurrent) {
            const nextPb = { ...stateRef.current.playback, currentTrackId: newId };
            stateRef.current.playback = nextPb;
            setPlayback(nextPb);
            if (wasPendingResume) {
              pendingResumeTrackIdRef.current = newId;
            } else {
              void loadTrackWithFeedback(movedTrack.path, resumePos, !wasPlaying);
            }
          }
        }
      } else if (!asSingle) {
        const nextSingles = stateRef.current.singleTrackIds.filter((id) => id !== trackId);
        stateRef.current.singleTrackIds = nextSingles;
        setSingleTrackIds(nextSingles);
      }
      await refreshLibrary();
      schedulePersist(150);
      return true;
    },
    [loadTrackWithFeedback, refreshLibrary, schedulePersist, showToast],
  );

  const moveTrackOutOfFolder = useCallback(
    async (trackId: string, sourceFolderPath: string): Promise<boolean> => {
      const cleaned = sourceFolderPath.replace(/[\\/]+$/, "");
      const sepIdx = Math.max(cleaned.lastIndexOf("\\"), cleaned.lastIndexOf("/"));
      if (sepIdx <= 0) {
        showToast(t(stateRef.current.settings.lang, "toastMoveError"), "error");
        return false;
      }
      const parentDir = cleaned.slice(0, sepIdx);
      return moveTrackToFolder(trackId, parentDir, true);
    },
    [moveTrackToFolder, showToast],
  );

  // Load lyrics lazily (prioritizes user-imported lyrics file, then sidecar/embedded lyrics)
  const activeCustomLyricPath = currentTrack ? customLyrics[currentTrack.id] ?? null : null;
  useEffect(() => {
    if (!currentTrack) {
      requestedLyricsIdRef.current = null;
      setLyricsState({ trackId: null, lines: [] });
      return;
    }
    if (!nowPlayingOpen) return;
    const tid = currentTrack.id;
    const reqKey = `${tid}|${activeCustomLyricPath ?? ""}|${lyricsVersion}`;
    if (requestedLyricsIdRef.current === reqKey) return;
    requestedLyricsIdRef.current = reqKey;

    let cancelled = false;
    let settled = false;
    setLyricsState({ trackId: tid, lines: [] });
    void (async () => {
      let lines: LyricLine[] | null = null;
      if (activeCustomLyricPath) {
        lines = await backend.getLyricsFromFile(activeCustomLyricPath);
      }
      if (!lines || lines.length === 0) {
        lines = await backend.getLyrics(currentTrack.path);
      }
      settled = true;
      if (!cancelled) {
        setLyricsState({ trackId: tid, lines: lines ?? [] });
      }
    })();
    return () => {
      cancelled = true;
      if (!settled && requestedLyricsIdRef.current === reqKey) {
        requestedLyricsIdRef.current = null;
      }
    };
  }, [nowPlayingOpen, currentTrack?.id, currentTrack?.path, activeCustomLyricPath, lyricsVersion]);

  const drainPendingOpenPaths = useCallback(async () => {
    if (!isTauri() || !hydratedRef.current) return;
    const paths = await backend.takePendingOpenPaths();
    if (paths && paths.length > 0) {
      await ingestPaths(paths, false, true);
    }
  }, [ingestPaths]);

  const handlersRef = useRef({
    togglePlayPause,
    stepTrack,
    advanceInPlaylist,
    drainPendingOpenPaths,
    flushPersist,
    refreshLibrary,
    showToast,
  });
  handlersRef.current = {
    togglePlayPause,
    stepTrack,
    advanceInPlaylist,
    drainPendingOpenPaths,
    flushPersist,
    refreshLibrary,
    showToast,
  };

  // Keep native recursive folder watcher synchronized with imported library root folders
  useEffect(() => {
    if (!isTauri() || !hydratedRef.current) return;
    const paths = folders.map((f) => f.path);
    const key = paths.map((p) => normalizePathKey(p)).sort().join("\0");
    if (key === lastWatchedKeyRef.current) return;
    lastWatchedKeyRef.current = key;
    void backend.watchLibraryFolders(paths);
  }, [folders]);

  // Hydrate persisted state from local state.json (migrating localStorage on first run),
  // re-hydrate asset URLs, and drain any cold-start CLI audio paths.
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;

    const rehydrateAssetUrls = async (bgPath: string | null, trackMap: Record<string, Track>) => {
      if (bgPath) {
        const bgUrl = await toAssetUrl(bgPath);
        if (!cancelled && bgUrl) {
          setSettings((s) => (s.bgImagePath === bgPath ? { ...s, bgImageUrl: bgUrl } : s));
        }
      }
      const updates: Record<string, string> = {};
      for (const tr of Object.values(trackMap)) {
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
    };

    void (async () => {
      const [raw, resumeRaw] = await Promise.all([
        backend.loadAppState(),
        backend.loadResumeState(),
      ]);
      if (cancelled) return;

      let activeData: PersistedState = initial;
      if (raw) {
        activeData = parsePersistedState(raw, resumeRaw);
        lastPersistTsRef.current = Math.max(lastPersistTsRef.current, activeData.savedAt ?? 0);
        const themeChanged =
          activeData.settings.theme !== stateRef.current.settings.theme ||
          activeData.settings.accent !== stateRef.current.settings.accent;
        if (themeChanged) {
          isFirstThemeRef.current = true;
        }
        document.documentElement.setAttribute("data-theme", activeData.settings.theme);
        document.documentElement.setAttribute("data-accent", activeData.settings.accent);

        const res = activeData.resume ?? null;
        const resTr = res ? activeData.tracks[res.trackId] : undefined;
        pendingResumeTrackIdRef.current = resTr ? resTr.id : null;
        const nextPlayback: PlaybackState = {
          currentTrackId: resTr ? resTr.id : null,
          currentPlaylistId: resTr ? (res?.playlistId ?? null) : null,
          currentPlaylistIndex: resTr ? (res?.playlistIndex ?? null) : null,
          isPlaying: false,
          positionSec: resTr ? (res?.positionSec ?? 0) : 0,
          durationSec: resTr ? resTr.durationSec || 0 : 0,
          volume: activeData.volume,
          muted: false,
          mode: activeData.mode,
          waveformPeaks: null,
        };
        const nextActivePl =
          activeData.playlists.find((p) => p.id === activeData.activePlaylistId) ?? activeData.playlists[0];
        stateRef.current = {
          ...stateRef.current,
          settings: activeData.settings,
          tracks: activeData.tracks,
          folders: activeData.folders,
          singleTrackIds: activeData.singleTrackIds,
          favoriteTrackIds: activeData.favoriteTrackIds,
          favoriteFolderIds: activeData.favoriteFolderIds,
          playlists: activeData.playlists,
          activePlaylist: nextActivePl,
          activePlaylistId: activeData.activePlaylistId,
          customLyrics: activeData.customLyrics ?? {},
          playback: nextPlayback,
        };

        setSettings(activeData.settings);
        setTracks(activeData.tracks);
        setFolders(activeData.folders);
        setSingleTrackIds(activeData.singleTrackIds);
        setFavoriteTrackIds(activeData.favoriteTrackIds);
        setFavoriteFolderIds(activeData.favoriteFolderIds);
        setPlaylists(activeData.playlists);
        setActivePlaylistId(activeData.activePlaylistId);
        setCustomLyrics(activeData.customLyrics ?? {});
        setTrackTags(activeData.trackTags ?? {});
        setTagOrder(activeData.tagOrder ?? []);
        const hydrateCols = async (list: Collection[]): Promise<Collection[]> =>
          Promise.all(
            list.map(async (c) => ({
              ...c,
              coverUrl: c.coverPath ? await toAssetUrl(c.coverPath) : undefined,
              ...(c.children && c.children.length > 0 ? { children: await hydrateCols(c.children) } : {}),
            })),
          );
        setCollections(await hydrateCols(activeData.collections ?? []));
        setPlayback(nextPlayback);
        hydratedRef.current = true;
      } else {
        hydratedRef.current = true;
        // Migrate existing localStorage snapshot (or fresh defaults) into state.json
        await flushPersist();
      }

      if (cancelled) return;
      void backend.setVolume(linearToDb(activeData.volume), false);
      void backend.setCloseToTray(activeData.settings.closeToTray);
      void backend.setTrayLang(activeData.settings.lang);

      const watchPaths = activeData.folders.map((f) => f.path);
      lastWatchedKeyRef.current = watchPaths.map((p) => normalizePathKey(p)).sort().join("\0");
      void backend.watchLibraryFolders(watchPaths);

      void rehydrateAssetUrls(activeData.settings.bgImagePath, activeData.tracks);
      await handlersRef.current.drainPendingOpenPaths();
      if (!cancelled && (activeData.folders.length > 0 || activeData.singleTrackIds.length > 0)) {
        void handlersRef.current.refreshLibrary();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initial, flushPersist]);

  // Subscribe to live libmpv backend, tray, single-instance open-with, and flush/quit events
  useEffect(() => {
    if (!isTauri()) return;
    void backend.playerStatus().then((st) => {
      if (st && !st.available) {
        console.error("[libmpv unavailable]", st.error);
        setPlayback((p) => (p.isPlaying ? { ...p, isPlaying: false } : p));
        handlersRef.current.showToast(
          t(stateRef.current.settings.lang, "toastPlayerUnavailable"),
          "error",
        );
      } else if (st?.loadedFrom) {
        console.info("[libmpv loaded]", st.loadedFrom);
      }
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
        if (pendingResumeTrackIdRef.current !== null || delayedPlayTimerRef.current !== null) return;
        setPlayback((p) => ({ ...p, positionSec: ev.positionSec }));
      });
      await register<{ durationSec: number }>("player://duration", (ev) => {
        if (pendingResumeTrackIdRef.current !== null || delayedPlayTimerRef.current !== null) return;
        setPlayback((p) => ({ ...p, durationSec: ev.durationSec }));
      });
      await register<{ isPlaying: boolean }>("player://state", (ev) => {
        if (pendingResumeTrackIdRef.current !== null || delayedPlayTimerRef.current !== null) return;
        setPlayback((p) => ({ ...p, isPlaying: ev.isPlaying }));
      });
      await register<{ message: string }>("player://error", (ev) => {
        console.error("[player error]", ev.message);
        setPlayback((p) => ({ ...p, isPlaying: false }));
        handlersRef.current.showToast(t(stateRef.current.settings.lang, "toastPlayError"), "error");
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
          pendingResumeTrackIdRef.current = null;
          setPlayback((p) => ({ ...p, positionSec: 0, isPlaying: true }));
          void loadTrackWithFeedback(tr.path, 0, false);
          return;
        }
        handlersRef.current.advanceInPlaylist(1);
      });
      await register<unknown>("app://open-paths", () => {
        void handlersRef.current.drainPendingOpenPaths();
      });
      await register<unknown>("library://changed", () => {
        void handlersRef.current.refreshLibrary();
      });
      await register<unknown>("tray://toggle-play", () => {
        handlersRef.current.togglePlayPause();
      });
      await register<unknown>("tray://prev", () => {
        handlersRef.current.stepTrack(-1);
      });
      await register<unknown>("tray://next", () => {
        handlersRef.current.stepTrack(1);
      });
      await register<unknown>("app://flush-state", () => {
        void handlersRef.current.flushPersist();
      });
      await register<unknown>("app://quit-requested", () => {
        void handlersRef.current.flushPersist().finally(() => {
          void backend.quitApp();
        });
      });
    })();
    return () => {
      disposed = true;
      for (const fn of unsubs) fn();
      unsubs.length = 0;
    };
  }, [loadTrackWithFeedback, playTrack]);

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

  const createLibraryTag = useCallback((rawTag: string) => {
    const clean = rawTag.trim().replace(/^#+/, "");
    if (!clean) return;
    setTagOrder((prev) => {
      const next = prev.slice();
      for (const list of Object.values(stateRef.current.trackTags)) {
        for (const tg of list) {
          if (!next.includes(tg)) next.push(tg);
        }
      }
      if (!next.includes(clean)) next.push(clean);
      return next;
    });
  }, []);

  const addTrackTag = useCallback((trackId: string, rawTag: string) => {
    const clean = rawTag.trim().replace(/^#+/, "");
    if (!clean) return;
    setTrackTags((prev) => {
      const existing = prev[trackId] ?? [];
      if (existing.includes(clean) || existing.length >= 5) return prev;
      return { ...prev, [trackId]: [...existing, clean] };
    });
    setTagOrder((prev) => {
      const next = prev.slice();
      for (const list of Object.values(stateRef.current.trackTags)) {
        for (const tg of list) {
          if (!next.includes(tg)) next.push(tg);
        }
      }
      if (!next.includes(clean)) next.push(clean);
      return next;
    });
  }, []);

  const removeTrackTag = useCallback((trackId: string, tag: string) => {
    setTrackTags((prev) => {
      const existing = prev[trackId];
      if (!existing || !existing.includes(tag)) return prev;
      const next = existing.filter((x) => x !== tag);
      if (next.length === 0) {
        const copy = { ...prev };
        delete copy[trackId];
        return copy;
      }
      return { ...prev, [trackId]: next };
    });
  }, []);

  const deleteLibraryTag = useCallback((tag: string) => {
    setTrackTags((prev) => {
      let changed = false;
      const copy: Record<string, string[]> = {};
      for (const [tid, list] of Object.entries(prev)) {
        if (list.includes(tag)) {
          changed = true;
          const next = list.filter((x) => x !== tag);
          if (next.length > 0) copy[tid] = next;
        } else {
          copy[tid] = list;
        }
      }
      return changed ? copy : prev;
    });
    setTagOrder((prev) => prev.filter((x) => x !== tag));
    setActiveTagFilter((cur) => (cur === tag ? null : cur));
  }, []);

  const renameLibraryTag = useCallback((oldTag: string, rawNewTag: string) => {
    const clean = rawNewTag.trim().replace(/^#+/, "");
    if (!clean || clean === oldTag) return;
    setTrackTags((prev) => {
      let changed = false;
      const copy: Record<string, string[]> = {};
      for (const [tid, list] of Object.entries(prev)) {
        if (list.includes(oldTag)) {
          changed = true;
          const next: string[] = [];
          for (const x of list) {
            const v = x === oldTag ? clean : x;
            if (!next.includes(v)) next.push(v);
          }
          copy[tid] = next;
        } else {
          copy[tid] = list;
        }
      }
      return changed ? copy : prev;
    });
    setTagOrder((prev) => {
      const next: string[] = [];
      for (const x of prev) {
        const v = x === oldTag ? clean : x;
        if (!next.includes(v)) next.push(v);
      }
      if (!next.includes(clean)) next.push(clean);
      return next;
    });
    setActiveTagFilter((cur) => (cur === oldTag ? clean : cur));
  }, []);

  const mapCols = (list: Collection[], fn: (c: Collection, depth: number) => Collection, depth = 0): Collection[] =>
    list.map((c) => {
      const next = fn(c, depth);
      return next.children ? { ...next, children: mapCols(next.children, fn, depth + 1) } : next;
    });

  const filterCols = (list: Collection[], pred: (c: Collection) => boolean): Collection[] =>
    list
      .filter(pred)
      .map((c) => (c.children ? { ...c, children: filterCols(c.children, pred) } : c));

  const createCollection = useCallback(
    (name: string, initialTrackIds: string[] = [], parentId?: string) => {
      const clean = name.trim();
      if (!clean) return;
      const node: Collection = { id: makeId("col"), name: clean, trackIds: Array.from(new Set(initialTrackIds)) };
      if (!parentId) {
        setCollections((prev) => [...prev, node]);
      } else {
        setCollections((prev) =>
          mapCols(prev, (c, depth) =>
            c.id === parentId && depth + 1 < MAX_COLLECTION_DEPTH
              ? { ...c, children: [...(c.children ?? []), node] }
              : c,
          ),
        );
      }
    },
    [],
  );

  const renameCollection = useCallback((id: string, name: string) => {
    const clean = name.trim();
    if (!clean) return;
    setCollections((prev) => mapCols(prev, (c) => (c.id === id ? { ...c, name: clean } : c)));
  }, []);

  const deleteCollection = useCallback((id: string) => {
    setCollections((prev) => filterCols(prev, (c) => c.id !== id));
  }, []);

  const addTracksToCollection = useCallback((collectionId: string, trackIds: string[]) => {
    if (trackIds.length === 0) return;
    setCollections((prev) =>
      mapCols(prev, (c) => {
        if (c.id !== collectionId) return c;
        const set = new Set(c.trackIds);
        const next = c.trackIds.slice();
        for (const tid of trackIds) {
          if (!set.has(tid)) {
            set.add(tid);
            next.push(tid);
          }
        }
        return { ...c, trackIds: next };
      }),
    );
  }, []);

  const removeTrackFromCollection = useCallback((collectionId: string, trackId: string) => {
    setCollections((prev) =>
      mapCols(prev, (c) =>
        c.id === collectionId ? { ...c, trackIds: c.trackIds.filter((tid) => tid !== trackId) } : c,
      ),
    );
  }, []);

  const setCollectionCover = useCallback(async (collectionId: string) => {
    const picked = await pickImageDialog();
    if (!picked) return;
    let storedPath = picked;
    if (isTauri()) {
      const cached = await backend.cacheCollectionCover(picked);
      if (cached) storedPath = cached;
    }
    const url = await toAssetUrl(storedPath);
    setCollections((prev) =>
      mapCols(prev, (c) => (c.id === collectionId ? { ...c, coverPath: storedPath, coverUrl: url } : c)),
    );
  }, []);

  const clearCollectionCover = useCallback((collectionId: string) => {
    setCollections((prev) =>
      mapCols(prev, (c) => (c.id === collectionId ? { ...c, coverPath: undefined, coverUrl: undefined } : c)),
    );
  }, []);

  const deleteTrackFromDisk = useCallback(
    async (trackId: string) => {
      const latest = stateRef.current;
      const tr = latest.tracks[trackId];
      if (!tr) return;
      const lang = latest.settings.lang;

      const isCurrent = latest.playback.currentTrackId === trackId;
      if (isTauri()) {
        const res = await backend.deleteTrackFile(tr.path, isCurrent);
        if (!res.ok) {
          showToast(res.error ?? (lang === "zh" ? "删除文件失败" : "Failed to delete file"), "error");
          return;
        }
      }

      const cur = stateRef.current;
      const pruneFolders = (list: FolderGroup[]): FolderGroup[] =>
        list.map((f) => ({
          ...f,
          trackIds: f.trackIds.filter((id) => id !== trackId),
          ...(f.subfolders ? { subfolders: pruneFolders(f.subfolders) } : {}),
        }));
      const nextFolders = pruneFolders(cur.folders);
      const nextSingles = cur.singleTrackIds.filter((id) => id !== trackId);
      const nextPlaylists = cur.playlists.map((pl) => ({
        ...pl,
        trackIds: pl.trackIds.filter((id) => id !== trackId),
      }));
      const pruneCols = (list: Collection[]): Collection[] =>
        list.map((col) => ({
          ...col,
          trackIds: col.trackIds.filter((id) => id !== trackId),
          ...(col.children ? { children: pruneCols(col.children) } : {}),
        }));
      const nextCollections = pruneCols(cur.collections);
      const nextFavs = cur.favoriteTrackIds.filter((id) => id !== trackId);
      const nextTrackTags =
        trackId in cur.trackTags
          ? (() => {
              const copy = { ...cur.trackTags };
              delete copy[trackId];
              return copy;
            })()
          : cur.trackTags;
      const nextCustomLyrics =
        trackId in cur.customLyrics
          ? (() => {
              const copy = { ...cur.customLyrics };
              delete copy[trackId];
              return copy;
            })()
          : cur.customLyrics;
      const nextTracks =
        trackId in cur.tracks
          ? (() => {
              const copy = { ...cur.tracks };
              delete copy[trackId];
              return copy;
            })()
          : cur.tracks;

      let nextPlayback = cur.playback;
      if (isCurrent) {
        if (delayedPlayTimerRef.current !== null) {
          window.clearTimeout(delayedPlayTimerRef.current);
          delayedPlayTimerRef.current = null;
        }
        pendingResumeTrackIdRef.current = null;
        shuffleSessionRef.current = null;
        nextPlayback = {
          ...cur.playback,
          currentTrackId: null,
          currentPlaylistIndex: null,
          isPlaying: false,
          positionSec: 0,
          durationSec: 0,
          waveformPeaks: null,
        };
      } else if (cur.playback.currentPlaylistId && cur.playback.currentPlaylistIndex !== null) {
        const oldPl = cur.playlists.find((p) => p.id === cur.playback.currentPlaylistId);
        if (oldPl) {
          const oldIdx = cur.playback.currentPlaylistIndex;
          let removedBefore = 0;
          for (let i = 0; i < Math.min(oldIdx, oldPl.trackIds.length); i += 1) {
            if (oldPl.trackIds[i] === trackId) removedBefore += 1;
          }
          if (removedBefore > 0) {
            shuffleSessionRef.current = null;
            nextPlayback = { ...cur.playback, currentPlaylistIndex: oldIdx - removedBefore };
          }
        }
      }

      stateRef.current.folders = nextFolders;
      stateRef.current.singleTrackIds = nextSingles;
      stateRef.current.playlists = nextPlaylists;
      stateRef.current.collections = nextCollections;
      stateRef.current.favoriteTrackIds = nextFavs;
      stateRef.current.trackTags = nextTrackTags;
      stateRef.current.customLyrics = nextCustomLyrics;
      stateRef.current.tracks = nextTracks;
      stateRef.current.playback = nextPlayback;

      setFolders(nextFolders);
      setSingleTrackIds(nextSingles);
      setPlaylists(nextPlaylists);
      setCollections(nextCollections);
      setFavoriteTrackIds(nextFavs);
      setTrackTags(nextTrackTags);
      setCustomLyrics(nextCustomLyrics);
      setTracks(nextTracks);
      if (nextPlayback !== cur.playback) {
        setPlayback(nextPlayback);
      }
      showToast(t(lang, "toastFileDeleted"));
    },
    [showToast],
  );

  const importFoldersAsCollections = useCallback(async () => {
    const picked = await pickFoldersDialog();
    if (!picked || picked.length === 0) return;
    await ingestPaths(picked, false);
    const created: Collection[] = [];
    for (const rawPath of picked) {
      const cleanPath = rawPath.replace(/[\\/]+$/, "");
      const name = cleanPath.split(/[\\/]/).pop()?.trim() || "Collection";
      const prefix = normalizePathKey(cleanPath) + "/";
      const matched: string[] = [];
      for (const tr of Object.values(stateRef.current.tracks)) {
        if (normalizePathKey(tr.path).startsWith(prefix)) {
          matched.push(tr.id);
        }
      }
      if (matched.length === 0) continue;
      created.push({
        id: makeId("col"),
        name,
        trackIds: matched,
      });
    }
    if (created.length > 0) {
      setCollections((prev) => [...prev, ...created]);
    }
  }, [ingestPaths]);

  const importFoldersToCollection = useCallback(
    async (collectionId: string) => {
      const picked = await pickFoldersDialog();
      if (!picked || picked.length === 0) return;
      const beforeIds = new Set(Object.keys(stateRef.current.tracks));
      await ingestPaths(picked, false);
      const prefixes = picked.map((p) => normalizePathKey(p).replace(/\/+$/, "") + "/");
      const matched: string[] = [];
      for (const tr of Object.values(stateRef.current.tracks)) {
        const key = normalizePathKey(tr.path);
        if (!beforeIds.has(tr.id) || prefixes.some((pre) => key.startsWith(pre))) {
          matched.push(tr.id);
        }
      }
      if (matched.length > 0) addTracksToCollection(collectionId, matched);
    },
    [ingestPaths, addTracksToCollection],
  );

  const importFilesToTag = useCallback(
    async (tag: string) => {
      const picked = await pickFilesDialog();
      if (!picked || picked.length === 0) return;
      const beforeIds = new Set(Object.keys(stateRef.current.tracks));
      await ingestPaths(picked, false);
      const pickedKeys = new Set(picked.map(normalizePathKey));
      for (const tr of Object.values(stateRef.current.tracks)) {
        if (!beforeIds.has(tr.id) || pickedKeys.has(normalizePathKey(tr.path))) {
          addTrackTag(tr.id, tag);
        }
      }
    },
    [ingestPaths, addTrackTag],
  );

  const importFoldersToTag = useCallback(
    async (tag: string) => {
      const picked = await pickFoldersDialog();
      if (!picked || picked.length === 0) return;
      const beforeIds = new Set(Object.keys(stateRef.current.tracks));
      await ingestPaths(picked, false);
      const prefixes = picked.map((p) => normalizePathKey(p).replace(/\/+$/, "") + "/");
      for (const tr of Object.values(stateRef.current.tracks)) {
        const key = normalizePathKey(tr.path);
        if (!beforeIds.has(tr.id) || prefixes.some((pre) => key.startsWith(pre))) {
          addTrackTag(tr.id, tag);
        }
      }
    },
    [ingestPaths, addTrackTag],
  );

  const importFilesToCollection = useCallback(
    async (collectionId: string) => {
      const picked = await pickFilesDialog();
      if (!picked || picked.length === 0) return;
      const beforeIds = new Set(Object.keys(stateRef.current.tracks));
      await ingestPaths(picked, false);
      // Match both newly ingested tracks and already-indexed tracks by normalized path
      const pickedKeys = new Set(picked.map(normalizePathKey));
      const matched: string[] = [];
      for (const tr of Object.values(stateRef.current.tracks)) {
        if (!beforeIds.has(tr.id) || pickedKeys.has(normalizePathKey(tr.path))) {
          matched.push(tr.id);
        }
      }
      if (matched.length > 0) addTracksToCollection(collectionId, matched);
    },
    [ingestPaths, addTracksToCollection],
  );

  const reorderTags = useCallback((orderedActiveTags: string[], fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= orderedActiveTags.length) return;
    const next = orderedActiveTags.slice();
    const [moved] = next.splice(fromIdx, 1);
    const insertAt = toIdx > fromIdx ? toIdx - 1 : toIdx;
    next.splice(Math.max(0, Math.min(next.length, insertAt)), 0, moved);
    setTagOrder(next);
  }, []);

  const openCollectionAsPlaylist = useCallback((name: string, trackIds: string[]) => {
    const cleanIds = trackIds.filter((id) => !!stateRef.current.tracks[id]);
    const id = makeId("pl");
    setPlaylists((prev) => [...prev, { id, name, trackIds: cleanIds }]);
    setActivePlaylistId(id);
  }, []);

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
    searchQuery,
    nowPlayingOpen,
    toast,
    customLyrics,
    trackTags,
    tagOrder,
    collections,
    createCollection,
    renameCollection,
    deleteCollection,
    addTracksToCollection,
    removeTrackFromCollection,
    setCollectionCover,
    clearCollectionCover,
    importFilesToCollection,
    importFoldersToCollection,
    importFoldersAsCollections,
    deleteTrackFromDisk,
    importFilesToTag,
    importFoldersToTag,
    activeTagFilter,
    setActiveTagFilter,
    addTrackTag,
    createLibraryTag,
    removeTrackTag,
    deleteLibraryTag,
    renameLibraryTag,
    reorderTags,
    lyrics: lyricsState.trackId === currentTrack?.id ? lyricsState.lines : [],
    lyricsTrackId: lyricsState.trackId,
    slideDirHint,
    playback,
    currentTrack,
    showToast,
    importLyricsForTrack,
    clearCustomLyricsForTrack,
    updateTrackTags,
    moveTrackToFolder,
    moveTrackOutOfFolder,
    setActivePlaylistId,
    setFavoritesExpanded,
    setSearchQuery,
    setNowPlayingOpen,
    toggleTheme,
    setAccent,
    chooseBackgroundImage,
    clearBackgroundImage,
    setBgOpacity,
    setBgBlur,
    setWindowOpacity,
    toggleWaveform,
    toggleShowCustomTags,
    toggleCustomCss,
    openCustomCssFile,
    reloadCustomCss,
    toggleCloseToTray,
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
    openCollectionAsPlaylist,
    renamePlaylist,
    reorderPlaylists,
    clearPlaylist,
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

export type PlayerStore = ReturnType<typeof usePlayerStore>;
