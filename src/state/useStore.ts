import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  backend,
  isTauri,
  listenEvent,
  pickFilesDialog,
  pickFoldersDialog,
  pickImageDialog,
  toAssetUrl,
  type FolderTreeDto,
} from "../lib/tauri";
import { linearToDb } from "../lib/format";
import { t, type Lang } from "../theme/i18n";
import {
  ACCENT_IDS,
  DEFAULT_TRACK_TAGS,
  TAG_KEYS,
  type AccentId,
  type AppSettings,
  type FolderGroup,
  type LyricLine,
  type PlaybackMode,
  type PlaybackState,
  type Playlist,
  type RowHeightMode,
  type RowWidthMode,
  type Track,
  type TrackTagKey,
  type UiScale,
} from "../types/player";

const STORAGE_KEY = "zeotrope.state.v1";

interface PersistedState {
  settings: AppSettings;
  tracks: Record<string, Track>;
  folders: FolderGroup[];
  singleTrackIds: string[];
  favoriteTrackIds: string[];
  favoriteFolderIds: string[];
  playlists: Playlist[];
  activePlaylistId: string;
  volume: number;
  mode: PlaybackMode;
}

function detectDefaultLang(): Lang {
  if (typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh")) {
    return "zh";
  }
  return "en";
}

function defaultSettings(): AppSettings {
  return {
    theme: "light",
    accent: "orange",
    bgImagePath: null,
    bgOpacity: 18,
    bgBlur: 0,
    lang: detectDefaultLang(),
    waveformEnabled: true,
    rowWidth: "full",
    rowHeight: "medium",
    enabledTags: [...DEFAULT_TRACK_TAGS],
    uiScale: 1,
    sidebarWidth: 268,
    sidebarCollapsed: false,
  };
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function collectFolderTrackIds(folder: FolderGroup): string[] {
  const out: string[] = [];
  if (folder.subfolders) {
    for (const sub of folder.subfolders) {
      out.push(...collectFolderTrackIds(sub));
    }
  }
  out.push(...folder.trackIds);
  return out;
}

function buildFolderGroup(dto: FolderTreeDto): FolderGroup {
  return {
    id: makeId("fld"),
    name: dto.name,
    path: dto.path,
    trackIds: dto.trackIds,
    subfolders: dto.subfolders.length > 0 ? dto.subfolders.map(buildFolderGroup) : undefined,
  };
}

function collectRemovedFolderIds(list: FolderGroup[], targetId: string, out: Set<string>): void {
  for (const f of list) {
    if (f.id === targetId) {
      const mark = (node: FolderGroup) => {
        out.add(node.id);
        node.subfolders?.forEach(mark);
      };
      mark(f);
      return;
    }
    if (f.subfolders) collectRemovedFolderIds(f.subfolders, targetId, out);
  }
}

function removeFolderInTree(list: FolderGroup[], targetId: string): FolderGroup[] {
  const out: FolderGroup[] = [];
  for (const f of list) {
    if (f.id === targetId) continue;
    const nextSubs = f.subfolders ? removeFolderInTree(f.subfolders, targetId) : undefined;
    const cleanedSubs = nextSubs && nextSubs.length > 0 ? nextSubs : undefined;
    if (f.subfolders && !cleanedSubs && f.trackIds.length === 0) continue;
    out.push(cleanedSubs === f.subfolders ? f : { ...f, subfolders: cleanedSubs });
  }
  return out;
}

function removeTrackInTree(list: FolderGroup[], folderId: string, trackId: string): FolderGroup[] {
  return list.map((f) => {
    if (f.id === folderId) {
      return { ...f, trackIds: f.trackIds.filter((id) => id !== trackId) };
    }
    if (f.subfolders) {
      return { ...f, subfolders: removeTrackInTree(f.subfolders, folderId, trackId) };
    }
    return f;
  });
}

function loadInitialState(): PersistedState {
  const settings = defaultSettings();
  const defaultPlId = "pl_default";
  const fallback: PersistedState = {
    settings,
    tracks: {},
    folders: [],
    singleTrackIds: [],
    favoriteTrackIds: [],
    favoriteFolderIds: [],
    playlists: [{ id: defaultPlId, name: t(settings.lang, "defaultPlaylist"), trackIds: [] }],
    activePlaylistId: defaultPlId,
    volume: 0.78,
    mode: "sequential",
  };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    const mergedSettings: AppSettings = {
      ...settings,
      ...(parsed.settings ?? {}),
      accent: ACCENT_IDS.includes(parsed.settings?.accent as AccentId)
        ? (parsed.settings!.accent as AccentId)
        : "orange",
      bgImagePath: parsed.settings?.bgImagePath ?? null,
      bgImageUrl: undefined,
      bgOpacity:
        typeof parsed.settings?.bgOpacity === "number"
          ? Math.max(0, Math.min(40, parsed.settings.bgOpacity))
          : 18,
      bgBlur:
        typeof parsed.settings?.bgBlur === "number"
          ? Math.max(0, Math.min(20, parsed.settings.bgBlur))
          : 0,
      sidebarWidth: Math.max(200, Math.min(420, parsed.settings?.sidebarWidth ?? 268)),
      enabledTags: Array.isArray(parsed.settings?.enabledTags)
        ? parsed.settings!.enabledTags.filter((k): k is TrackTagKey => TAG_KEYS.includes(k as TrackTagKey))
        : [...DEFAULT_TRACK_TAGS],
    };
    const playlists =
      Array.isArray(parsed.playlists) && parsed.playlists.length > 0
        ? parsed.playlists
        : fallback.playlists;
    const activePlaylistId = playlists.some((p) => p.id === parsed.activePlaylistId)
      ? parsed.activePlaylistId!
      : playlists[0].id;
    return {
      settings: mergedSettings,
      tracks: parsed.tracks ?? {},
      folders: Array.isArray(parsed.folders) ? parsed.folders : [],
      singleTrackIds: Array.isArray(parsed.singleTrackIds) ? parsed.singleTrackIds : [],
      favoriteTrackIds: Array.isArray(parsed.favoriteTrackIds) ? parsed.favoriteTrackIds : [],
      favoriteFolderIds: Array.isArray(parsed.favoriteFolderIds) ? parsed.favoriteFolderIds : [],
      playlists,
      activePlaylistId,
      volume: typeof parsed.volume === "number" ? Math.max(0, Math.min(1, parsed.volume)) : 0.78,
      mode:
        parsed.mode === "repeat_one" || parsed.mode === "shuffle" || parsed.mode === "sequential"
          ? parsed.mode
          : "sequential",
    };
  } catch {
    return fallback;
  }
}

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

  // Persist lightweight state to localStorage (strip transient asset URLs)
  useEffect(() => {
    const { bgImageUrl: _omitBgUrl, ...persistableSettings } = settings;
    const payload: PersistedState = {
      settings: persistableSettings,
      tracks,
      folders,
      singleTrackIds,
      favoriteTrackIds,
      favoriteFolderIds,
      playlists,
      activePlaylistId,
      volume: playback.volume,
      mode: playback.mode,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore quota errors (Phase 2/3 switches persistence to SQLite)
    }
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
  ]);

  // Active playlist & track helpers
  const activePlaylist = useMemo(
    () => playlists.find((p) => p.id === activePlaylistId) ?? playlists[0],
    [playlists, activePlaylistId],
  );

  const currentTrack = playback.currentTrackId ? tracks[playback.currentTrackId] ?? null : null;

  const stateRef = useRef({ activePlaylist, tracks, playback });
  stateRef.current = { activePlaylist, tracks, playback };

  // Settings mutations
  const toggleTheme = useCallback(() => {
    setSettings((s) => ({ ...s, theme: s.theme === "light" ? "dark" : "light" }));
  }, []);

  const setAccent = useCallback((accent: AccentId) => {
    setSettings((s) => ({ ...s, accent }));
  }, []);

  const chooseBackgroundImage = useCallback(async () => {
    const rawPath = await pickImageDialog();
    if (!rawPath) return;
    let cachedPath = (await backend.prepareBackground(rawPath)) ?? rawPath;
    let url = await toAssetUrl(cachedPath);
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
      };
      img.src = url;
    }
  }, []);

  const clearBackgroundImage = useCallback(() => {
    setSettings((s) => ({ ...s, bgImagePath: null, bgImageUrl: undefined }));
  }, []);

  const setBgOpacity = useCallback((bgOpacity: number) => {
    setSettings((s) => ({ ...s, bgOpacity: Math.max(0, Math.min(40, Math.round(bgOpacity))) }));
  }, []);

  const setBgBlur = useCallback((bgBlur: number) => {
    setSettings((s) => ({ ...s, bgBlur: Math.max(0, Math.min(20, Math.round(bgBlur))) }));
  }, []);

  const toggleWaveform = useCallback(() => {
    setSettings((s) => ({ ...s, waveformEnabled: !s.waveformEnabled }));
  }, []);

  const setRowWidth = useCallback((rowWidth: RowWidthMode) => {
    setSettings((s) => ({ ...s, rowWidth }));
  }, []);

  const setRowHeight = useCallback((rowHeight: RowHeightMode) => {
    setSettings((s) => ({ ...s, rowHeight }));
  }, []);

  const toggleTag = useCallback((key: TrackTagKey) => {
    setSettings((s) => {
      const has = s.enabledTags.includes(key);
      const next = has
        ? s.enabledTags.filter((k) => k !== key)
        : TAG_KEYS.filter((k) => k === key || s.enabledTags.includes(k));
      return { ...s, enabledTags: next };
    });
  }, []);

  const setAllTags = useCallback((keys: TrackTagKey[]) => {
    setSettings((s) => ({ ...s, enabledTags: TAG_KEYS.filter((k) => keys.includes(k)) }));
  }, []);

  const resetTags = useCallback(() => {
    setSettings((s) => ({ ...s, enabledTags: [...DEFAULT_TRACK_TAGS] }));
  }, []);

  const setUiScale = useCallback((uiScale: UiScale) => {
    setSettings((s) => ({ ...s, uiScale }));
  }, []);

  const setLang = useCallback((lang: Lang) => {
    setSettings((s) => ({ ...s, lang }));
  }, []);

  const setSidebarWidth = useCallback((width: number) => {
    setSettings((s) => ({ ...s, sidebarWidth: Math.max(200, Math.min(420, Math.round(width))) }));
  }, []);

  const setSidebarCollapsed = useCallback((collapsed: boolean) => {
    setSettings((s) => ({ ...s, sidebarCollapsed: collapsed }));
  }, []);

  // Folder & favorite mutations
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

  const removeFolder = useCallback((folderId: string) => {
    setFolders((prev) => {
      const removedIds = new Set<string>();
      collectRemovedFolderIds(prev, folderId, removedIds);
      if (removedIds.size > 0) {
        setFavoriteFolderIds((favs) => favs.filter((id) => !removedIds.has(id)));
      }
      return removeFolderInTree(prev, folderId);
    });
  }, []);

  const removeSingleTrack = useCallback((trackId: string) => {
    setSingleTrackIds((prev) => prev.filter((id) => id !== trackId));
  }, []);

  const removeTrackFromFolder = useCallback((folderId: string, trackId: string) => {
    setFolders((prev) => removeTrackInTree(prev, folderId, trackId));
  }, []);

  // Import audio folders / files
  const ingestPaths = useCallback(async (paths: string[], asSingles = false) => {
    if (paths.length === 0) return;
    if (!isTauri()) return;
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
      const groups = trees.map(buildFolderGroup);
      setFolders((prev) => [...prev, ...groups]);
    }

    setPlaylists((prev) =>
      prev.map((pl) =>
        pl.id === activePlaylistId ? { ...pl, trackIds: [...pl.trackIds, ...ids] } : pl,
      ),
    );
  }, [activePlaylistId]);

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
    setPlaylists((prev) => {
      const nextNum = prev.length + 1;
      const id = makeId("pl");
      const name = `${t(settings.lang, "newPlaylistPrefix")} ${nextNum}`;
      setActivePlaylistId(id);
      return [...prev, { id, name, trackIds: [] }];
    });
  }, [settings.lang]);

  const renamePlaylist = useCallback((id: string, nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    setPlaylists((prev) => prev.map((pl) => (pl.id === id ? { ...pl, name: trimmed } : pl)));
  }, []);

  const deletePlaylist = useCallback((id: string) => {
    const now = Date.now();
    // Guard against rapid double-click accidentally removing two tabs in sequence.
    if (now - lastCloseTabRef.current < 180) return;
    lastCloseTabRef.current = now;
    setPlaylists((prev) => {
      if (prev.length <= 1) return prev;
      const idx = prev.findIndex((p) => p.id === id);
      if (idx === -1) return prev;
      const next = prev.filter((p) => p.id !== id);
      setActivePlaylistId((cur) => {
        if (cur !== id) return cur;
        return next[Math.min(idx, next.length - 1)].id;
      });
      setPlayback((pb) =>
        pb.currentPlaylistId === id
          ? { ...pb, currentPlaylistId: null, currentPlaylistIndex: null }
          : pb,
      );
      return next;
    });
  }, []);

  const appendToActivePlaylist = useCallback(
    (trackIds: string[]) => {
      setPlaylists((prev) =>
        prev.map((pl) => (pl.id === activePlaylistId ? { ...pl, trackIds: [...pl.trackIds, ...trackIds] } : pl)),
      );
    },
    [activePlaylistId],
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
        if (index === pb.currentPlaylistIndex) {
          return { ...pb, currentPlaylistIndex: null };
        }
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
        if (pb.currentPlaylistId !== activePlaylistId || pb.currentPlaylistIndex === null) {
          return pb;
        }
        const cur = pb.currentPlaylistIndex;
        if (cur === fromIdx) {
          return { ...pb, currentPlaylistIndex: target };
        }
        if (fromIdx < cur && cur <= target) {
          return { ...pb, currentPlaylistIndex: cur - 1 };
        }
        if (target <= cur && cur < fromIdx) {
          return { ...pb, currentPlaylistIndex: cur + 1 };
        }
        return pb;
      });
    },
    [activePlaylistId, activePlaylist.trackIds.length],
  );

  // Playback actions
  const playTrack = useCallback(
    (trackId: string, playlistCtx?: { playlistId: string; index: number } | null) => {
      const tr = tracks[trackId];
      if (!tr) return;
      setPlayback((p) => ({
        ...p,
        currentTrackId: trackId,
        currentPlaylistId: playlistCtx ? playlistCtx.playlistId : null,
        currentPlaylistIndex: playlistCtx ? playlistCtx.index : null,
        isPlaying: true,
        positionSec: 0,
        durationSec: tr.durationSec || 0,
        waveformPeaks: null,
      }));
      void backend.loadTrack(tr.path);
      void backend.setVolume(linearToDb(playback.volume), playback.muted);
      if (settings.waveformEnabled) {
        void backend.getWaveform(tr.path).then((peaks) => {
          if (peaks) {
            setPlayback((p) => (p.currentTrackId === trackId ? { ...p, waveformPeaks: peaks } : p));
          }
        });
      }
      if (zoetropeOpen) {
        setLyricsState({ trackId, lines: [] });
        void backend.getLyrics(tr.path).then((lines) => {
          setLyricsState((prev) => (prev.trackId === trackId ? { trackId, lines: lines ?? [] } : prev));
        });
      } else {
        setLyricsState({ trackId: null, lines: [] });
      }
    },
    [tracks, playback.volume, playback.muted, settings.waveformEnabled, zoetropeOpen],
  );

  const replaceAndPlay = useCallback(
    (trackIds: string[], startIndex = 0) => {
      if (trackIds.length === 0) return;
      setPlaylists((prev) =>
        prev.map((pl) => (pl.id === activePlaylistId ? { ...pl, trackIds: [...trackIds] } : pl)),
      );
      const clampedIdx = Math.max(0, Math.min(trackIds.length - 1, startIndex));
      const target = trackIds[clampedIdx];
      playTrack(target, { playlistId: activePlaylistId, index: clampedIdx });
    },
    [activePlaylistId, playTrack],
  );

  const togglePlayPause = useCallback(() => {
    setPlayback((p) => {
      if (!p.currentTrackId && activePlaylist.trackIds.length > 0) {
        const firstId = activePlaylist.trackIds[0];
        const tr = tracks[firstId];
        if (tr) {
          void backend.loadTrack(tr.path);
          return {
            ...p,
            currentTrackId: firstId,
            currentPlaylistId: activePlaylist.id,
            currentPlaylistIndex: 0,
            isPlaying: true,
            positionSec: 0,
            durationSec: tr.durationSec || 0,
          };
        }
      }
      const next = !p.isPlaying;
      void backend.playPause(next);
      return { ...p, isPlaying: next };
    });
  }, [activePlaylist.id, activePlaylist.trackIds, tracks]);

  const stepTrack = useCallback(
    (dir: 1 | -1) => {
      const ids = activePlaylist.trackIds;
      if (ids.length === 0) return;
      setSlideDirHint({ dir, at: Date.now() });
      const curIdx =
        playback.currentPlaylistId === activePlaylist.id &&
        playback.currentPlaylistIndex !== null &&
        playback.currentPlaylistIndex < ids.length
          ? playback.currentPlaylistIndex
          : playback.currentTrackId
            ? ids.indexOf(playback.currentTrackId)
            : -1;
      if (playback.mode === "shuffle" && ids.length > 1) {
        let rand = Math.floor(Math.random() * ids.length);
        if (rand === curIdx) rand = (rand + 1) % ids.length;
        playTrack(ids[rand], { playlistId: activePlaylist.id, index: rand });
        return;
      }
      const nextIdx =
        curIdx === -1 ? (dir > 0 ? 0 : ids.length - 1) : (curIdx + dir + ids.length) % ids.length;
      playTrack(ids[nextIdx], { playlistId: activePlaylist.id, index: nextIdx });
    },
    [
      activePlaylist.id,
      activePlaylist.trackIds,
      playback.currentPlaylistId,
      playback.currentPlaylistIndex,
      playback.currentTrackId,
      playback.mode,
      playTrack,
    ],
  );

  const seekTo = useCallback((posSec: number) => {
    setPlayback((p) => {
      const clamped = Math.max(0, Math.min(p.durationSec || 0, posSec));
      void backend.seek(clamped);
      return { ...p, positionSec: clamped };
    });
  }, []);

  const setVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    setPlayback((p) => {
      void backend.setVolume(linearToDb(clamped), false);
      return { ...p, volume: clamped, muted: false };
    });
  }, []);

  const toggleMute = useCallback(() => {
    setPlayback((p) => {
      const nextMuted = !p.muted;
      void backend.setVolume(linearToDb(p.volume), nextMuted);
      return { ...p, muted: nextMuted };
    });
  }, []);

  const cyclePlaybackMode = useCallback(() => {
    setPlayback((p) => {
      const next: PlaybackMode =
        p.mode === "sequential" ? "repeat_one" : p.mode === "repeat_one" ? "shuffle" : "sequential";
      return { ...p, mode: next };
    });
  }, []);

  // Load lyrics lazily when opening Zoetrope or switching tracks while open
  useEffect(() => {
    if (!zoetropeOpen || !currentTrack) return;
    if (lyricsState.trackId === currentTrack.id) return;
    const tid = currentTrack.id;
    let cancelled = false;
    setLyricsState({ trackId: tid, lines: [] });
    void backend.getLyrics(currentTrack.path).then((lines) => {
      if (!cancelled) {
        setLyricsState((prev) => (prev.trackId === tid ? { trackId: tid, lines: lines ?? [] } : prev));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [zoetropeOpen, currentTrack, lyricsState.trackId]);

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
      if (st && !st.available) {
        console.error("[libmpv unavailable]", st.error);
      } else if (st?.loadedFrom) {
        console.info("[libmpv loaded]", st.loadedFrom);
      }
    });

    const unsubs: Array<() => void> = [];
    void (async () => {
      unsubs.push(
        await listenEvent<{ positionSec: number }>("player://position", (ev) => {
          setPlayback((p) => ({ ...p, positionSec: ev.positionSec }));
        }),
      );
      unsubs.push(
        await listenEvent<{ durationSec: number }>("player://duration", (ev) => {
          setPlayback((p) => ({ ...p, durationSec: ev.durationSec }));
        }),
      );
      unsubs.push(
        await listenEvent<{ isPlaying: boolean }>("player://state", (ev) => {
          setPlayback((p) => ({ ...p, isPlaying: ev.isPlaying }));
        }),
      );
      unsubs.push(
        await listenEvent<{ message: string }>("player://error", (ev) => {
          console.error("[player error]", ev.message);
          setPlayback((p) => ({ ...p, isPlaying: false }));
        }),
      );
      unsubs.push(
        await listenEvent<{ reason: string }>("player://ended", () => {
          const { activePlaylist: pl, tracks: trMap, playback: pb } = stateRef.current;
          const ids = pl.trackIds;
          if (ids.length === 0) {
            setPlayback((p) => ({ ...p, isPlaying: false, positionSec: 0 }));
            return;
          }
          if (pb.mode === "repeat_one" && pb.currentTrackId && trMap[pb.currentTrackId]) {
            const tr = trMap[pb.currentTrackId];
            setPlayback((p) => ({ ...p, positionSec: 0, isPlaying: true }));
            void backend.loadTrack(tr.path);
            return;
          }
          const curIdx =
            pb.currentPlaylistId === pl.id &&
            pb.currentPlaylistIndex !== null &&
            pb.currentPlaylistIndex < ids.length
              ? pb.currentPlaylistIndex
              : pb.currentTrackId
                ? ids.indexOf(pb.currentTrackId)
                : -1;
          let nextIdx: number;
          if (pb.mode === "shuffle" && ids.length > 1) {
            let rand = Math.floor(Math.random() * ids.length);
            if (rand === curIdx) rand = (rand + 1) % ids.length;
            nextIdx = rand;
          } else {
            nextIdx = (curIdx + 1 + ids.length) % ids.length;
          }
          const nextId = ids[nextIdx];
          const nextTr = trMap[nextId];
          if (nextTr) {
            setSlideDirHint({ dir: 1, at: Date.now() });
            setPlayback((p) => ({
              ...p,
              currentTrackId: nextId,
              currentPlaylistId: pl.id,
              currentPlaylistIndex: nextIdx,
              isPlaying: true,
              positionSec: 0,
              durationSec: nextTr.durationSec || 0,
              waveformPeaks: null,
            }));
            void backend.loadTrack(nextTr.path);
          }
        }),
      );
    })();
    return () => {
      for (const fn of unsubs) fn();
    };
  }, [initial.volume]);

  // Lazy-fetch waveform when user toggles waveform ON during playback
  useEffect(() => {
    if (!settings.waveformEnabled || !currentTrack || playback.waveformPeaks) return;
    const id = currentTrack.id;
    void backend.getWaveform(currentTrack.path).then((peaks) => {
      if (peaks) {
        setPlayback((p) => (p.currentTrackId === id ? { ...p, waveformPeaks: peaks } : p));
      }
    });
  }, [settings.waveformEnabled, currentTrack, playback.waveformPeaks]);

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
    importFolders,
    importFiles,
    createPlaylist,
    renamePlaylist,
    deletePlaylist,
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
