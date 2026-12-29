/**
 * @file Pure library-tree, playlist-navigation, orphan-pruning, and persistence helpers used by
 * `useStore.ts`. Kept free of React hooks so transformations stay deterministic and easy to test.
 */
import type { FolderTreeDto } from "../lib/tauri";
import { t, type Lang } from "../theme/i18n";
import {
  ACCENT_IDS,
  DEFAULT_TRACK_TAGS,
  TAG_KEYS,
  type AccentId,
  type AppSettings,
  type Collection,
  type FolderGroup,
  type PlaybackMode,
  type PlaybackState,
  type Playlist,
  type ResumeState,
  type Track,
  type TrackTagKey,
} from "../types/player";

export const STORAGE_KEY = "kapok.state.v1";
const LEGACY_STORAGE_KEY = "zeotrope.state.v1";
export const MAX_COLLECTION_DEPTH = 3;

/** Flattens a nested collection tree into display-labeled entries (`Parent / Child`) for menus. */
export function flattenCollections(
  list: Collection[],
  prefix = "",
  depth = 0,
): Array<{ id: string; label: string; depth: number }> {
  if (depth >= MAX_COLLECTION_DEPTH) return [];
  const out: Array<{ id: string; label: string; depth: number }> = [];
  for (const col of list) {
    const label = prefix ? `${prefix} / ${col.name}` : col.name;
    out.push({ id: col.id, label, depth });
    if (col.children && col.children.length > 0 && depth + 1 < MAX_COLLECTION_DEPTH) {
      out.push(...flattenCollections(col.children, label, depth + 1));
    }
  }
  return out;
}

export interface PersistedState {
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
  resume?: ResumeState | null;
  customLyrics?: Record<string, string>;
  trackTags?: Record<string, string[]>;
  tagOrder?: string[];
  collections?: Collection[];
  savedAt?: number;
}

export interface ShuffleSession {
  playlistId: string;
  length: number;
  history: number[];
  cursor: number;
  bag: number[];
}

const MAX_SHUFFLE_HISTORY = 200;

function shuffledIndices(length: number, excludeIndex?: number): number[] {
  const arr: number[] = [];
  for (let i = 0; i < length; i += 1) {
    if (excludeIndex !== undefined && i === excludeIndex && length > 1) continue;
    arr.push(i);
  }
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Steps a Fisher-Yates shuffle bag with reversible playback history so every track in the
 * playlist plays once per cycle without consecutive repeats and `Previous` walks back through
 * the actual songs heard.
 */
export function stepShuffleSession(
  prevSession: ShuffleSession | null,
  playlistId: string,
  length: number,
  currentIdx: number | null,
  dir: 1 | -1,
): { nextIndex: number | null; session: ShuffleSession | null } {
  if (length <= 0) return { nextIndex: null, session: null };
  if (length === 1) return { nextIndex: 0, session: null };

  const validCurrent = currentIdx !== null && currentIdx >= 0 && currentIdx < length ? currentIdx : null;
  let session: ShuffleSession;
  if (
    prevSession &&
    prevSession.playlistId === playlistId &&
    prevSession.length === length &&
    (validCurrent === null || prevSession.history[prevSession.cursor] === validCurrent)
  ) {
    session = {
      playlistId,
      length,
      history: prevSession.history.slice(),
      cursor: prevSession.cursor,
      bag: prevSession.bag.slice(),
    };
  } else if (validCurrent !== null) {
    session = {
      playlistId,
      length,
      history: [validCurrent],
      cursor: 0,
      bag: shuffledIndices(length, validCurrent),
    };
  } else {
    session = {
      playlistId,
      length,
      history: [],
      cursor: -1,
      bag: shuffledIndices(length),
    };
  }

  if (dir < 0) {
    if (session.cursor > 0) {
      session.cursor -= 1;
      return { nextIndex: session.history[session.cursor], session };
    }
    if (session.bag.length === 0) {
      session.bag = shuffledIndices(length, validCurrent ?? undefined);
    }
    const prevIdx = session.bag.pop()!;
    session.history.unshift(prevIdx);
    if (session.history.length > MAX_SHUFFLE_HISTORY) {
      session.history.pop();
    }
    session.cursor = 0;
    return { nextIndex: prevIdx, session };
  }

  if (session.cursor >= 0 && session.cursor < session.history.length - 1) {
    session.cursor += 1;
    return { nextIndex: session.history[session.cursor], session };
  }

  if (session.bag.length === 0) {
    session.bag = shuffledIndices(length);
    if (validCurrent !== null && session.bag.length > 1 && session.bag[session.bag.length - 1] === validCurrent) {
      [session.bag[session.bag.length - 1], session.bag[0]] = [
        session.bag[0],
        session.bag[session.bag.length - 1],
      ];
    }
  }
  const nextIdx = session.bag.pop()!;
  session.history.push(nextIdx);
  if (session.history.length > MAX_SHUFFLE_HISTORY) {
    session.history.shift();
  }
  session.cursor = session.history.length - 1;
  return { nextIndex: nextIdx, session };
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
    windowOpacity: 100,
    customCssEnabled: false,
    lang: detectDefaultLang(),
    waveformEnabled: true,
    closeToTray: true,
    playlistViewMode: "gallery",
    rowWidth: "full",
    rowHeight: "medium",
    enabledTags: [...DEFAULT_TRACK_TAGS],
    showCustomTags: true,
    uiScale: 1,
    sidebarWidth: 268,
    sidebarCollapsed: false,
  };
}

export function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** Flattens all track IDs under a folder node (depth-first: subfolders first, then direct tracks). */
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

export function normalizePathKey(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function buildFolderGroup(
  dto: FolderTreeDto,
  existingByPath?: Map<string, FolderGroup>,
): FolderGroup {
  const existing = existingByPath?.get(normalizePathKey(dto.path));
  return {
    id: existing?.id ?? makeId("fld"),
    name: dto.name,
    path: dto.path,
    trackIds: dto.trackIds,
    subfolders:
      dto.subfolders.length > 0
        ? dto.subfolders.map((sub) => buildFolderGroup(sub, existingByPath))
        : undefined,
  };
}

export function indexFoldersByPath(list: FolderGroup[], out: Map<string, FolderGroup>): void {
  for (const f of list) {
    out.set(normalizePathKey(f.path), f);
    if (f.subfolders) indexFoldersByPath(f.subfolders, out);
  }
}

export function collectAllFolderIds(list: FolderGroup[], out: Set<string>): void {
  for (const f of list) {
    out.add(f.id);
    if (f.subfolders) collectAllFolderIds(f.subfolders, out);
  }
}

export function collectRemovedFolderIds(list: FolderGroup[], targetId: string, out: Set<string>): void {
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

export function removeFolderInTree(list: FolderGroup[], targetId: string): FolderGroup[] {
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

export function removeTrackInTree(list: FolderGroup[], folderId: string, trackId: string): FolderGroup[] {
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

export function collectReferencedTrackIds(
  folders: FolderGroup[],
  singleTrackIds: string[],
  playlists: Playlist[],
  currentTrackId: string | null,
): Set<string> {
  const refs = new Set<string>();
  for (const f of folders) {
    for (const id of collectFolderTrackIds(f)) refs.add(id);
  }
  for (const id of singleTrackIds) refs.add(id);
  for (const pl of playlists) {
    for (const id of pl.trackIds) refs.add(id);
  }
  if (currentTrackId) refs.add(currentTrackId);
  return refs;
}

export function pruneTrackRecord(
  tracks: Record<string, Track>,
  keepIds: Set<string>,
): Record<string, Track> {
  let changed = false;
  for (const id of Object.keys(tracks)) {
    if (!keepIds.has(id)) {
      changed = true;
      break;
    }
  }
  if (!changed) return tracks;
  const next: Record<string, Track> = {};
  for (const [id, tr] of Object.entries(tracks)) {
    if (keepIds.has(id)) next[id] = tr;
  }
  return next;
}

export function pruneStringRecord(
  record: Record<string, string>,
  keepIds: Set<string>,
): Record<string, string> {
  let changed = false;
  for (const id of Object.keys(record)) {
    if (!keepIds.has(id)) {
      changed = true;
      break;
    }
  }
  if (!changed) return record;
  const next: Record<string, string> = {};
  for (const [id, val] of Object.entries(record)) {
    if (keepIds.has(id)) next[id] = val;
  }
  return next;
}

export function stripTransientTrackUrls(tracks: Record<string, Track>): Record<string, Track> {
  const out: Record<string, Track> = {};
  for (const [id, tr] of Object.entries(tracks)) {
    if (tr.coverUrl !== undefined) {
      const { coverUrl: _omit, ...rest } = tr;
      out[id] = rest;
    } else {
      out[id] = tr;
    }
  }
  return out;
}

/** Resolves the playlist currently driving playback, falling back to `activePlaylist`. */
export function resolvePlayingPlaylist(
  playlists: Playlist[],
  activePlaylist: Playlist,
  currentPlaylistId: string | null,
): Playlist {
  return (currentPlaylistId && playlists.find((p) => p.id === currentPlaylistId)) || activePlaylist;
}

/** Computes the next track index within `playlist` honoring sequential/shuffle modes and `dir`. */
export function pickNextPlaylistIndex(
  playlist: Playlist,
  playback: PlaybackState,
  dir: 1 | -1,
): number | null {
  const ids = playlist.trackIds;
  if (ids.length === 0) return null;
  const curIdx =
    playback.currentPlaylistId === playlist.id &&
    playback.currentPlaylistIndex !== null &&
    playback.currentPlaylistIndex < ids.length
      ? playback.currentPlaylistIndex
      : playback.currentTrackId
        ? ids.indexOf(playback.currentTrackId)
        : -1;

  if (playback.mode === "shuffle" && ids.length > 1) {
    let rand = Math.floor(Math.random() * ids.length);
    if (rand === curIdx) rand = (rand + 1) % ids.length;
    return rand;
  }
  return curIdx === -1 ? (dir > 0 ? 0 : ids.length - 1) : (curIdx + dir + ids.length) % ids.length;
}

export function createDefaultState(): PersistedState {
  const settings = defaultSettings();
  const defaultPlId = "pl_default";
  return {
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
    resume: null,
    customLyrics: {},
  };
}

/** Parses and validates a serialized `PersistedState` JSON string (plus optional fresher `resume.json`). */
export function parsePersistedState(raw: string, resumeRaw?: string | null): PersistedState {
  const fallback = createDefaultState();
  const settings = fallback.settings;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    const stateSavedAt =
      typeof parsed.savedAt === "number" && Number.isFinite(parsed.savedAt) ? parsed.savedAt : 0;
    let rawResume: ResumeState | null | undefined = parsed.resume;
    let effectiveSavedAt = stateSavedAt;

    if (resumeRaw) {
      try {
        const env = JSON.parse(resumeRaw) as { resume?: ResumeState | null; savedAt?: number };
        if (
          env &&
          typeof env === "object" &&
          typeof env.savedAt === "number" &&
          Number.isFinite(env.savedAt) &&
          env.savedAt >= stateSavedAt &&
          "resume" in env
        ) {
          rawResume = env.resume ?? null;
          effectiveSavedAt = env.savedAt;
        }
      } catch {
        // Ignore malformed resume.json and fall back to state.json resume
      }
    }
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
      windowOpacity:
        typeof parsed.settings?.windowOpacity === "number"
          ? Math.max(60, Math.min(100, Math.round(parsed.settings.windowOpacity)))
          : 100,
      customCssEnabled: Boolean(parsed.settings?.customCssEnabled),
      showCustomTags:
        typeof parsed.settings?.showCustomTags === "boolean"
          ? parsed.settings.showCustomTags
          : true,
      closeToTray:
        typeof parsed.settings?.closeToTray === "boolean" ? parsed.settings.closeToTray : true,
      playlistViewMode:
        parsed.settings?.playlistViewMode === "gallery" ? "gallery" : "list",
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
    const tracks = parsed.tracks && typeof parsed.tracks === "object" ? parsed.tracks : {};
    let resume: ResumeState | null = null;
    if (
      rawResume &&
      typeof rawResume.trackId === "string" &&
      tracks[rawResume.trackId]
    ) {
      const tr = tracks[rawResume.trackId];
      const rawPos =
        typeof rawResume.positionSec === "number" && Number.isFinite(rawResume.positionSec)
          ? Math.max(0, rawResume.positionSec)
          : 0;
      const safePos =
        tr.durationSec > 0 && rawPos >= tr.durationSec - 1.5
          ? 0
          : tr.durationSec > 0
            ? Math.min(tr.durationSec, rawPos)
            : rawPos;
      let playlistId: string | null = null;
      let playlistIndex: number | null = null;
      if (typeof rawResume.playlistId === "string") {
        const pl = playlists.find((p) => p.id === rawResume!.playlistId);
        if (pl) {
          playlistId = pl.id;
          const idx = rawResume.playlistIndex;
          if (typeof idx === "number" && idx >= 0 && idx < pl.trackIds.length && pl.trackIds[idx] === tr.id) {
            playlistIndex = idx;
          } else {
            const found = pl.trackIds.indexOf(tr.id);
            playlistIndex = found >= 0 ? found : null;
          }
        }
      }
      resume = {
        trackId: tr.id,
        playlistId,
        playlistIndex,
        positionSec: safePos,
      };
    }
    const customLyrics: Record<string, string> = {};
    if (parsed.customLyrics && typeof parsed.customLyrics === "object") {
      for (const [k, v] of Object.entries(parsed.customLyrics)) {
        if (typeof v === "string" && v.trim().length > 0 && tracks[k]) {
          customLyrics[k] = v;
        }
      }
    }
    const trackTags: Record<string, string[]> = {};
    if (parsed.trackTags && typeof parsed.trackTags === "object") {
      for (const [k, v] of Object.entries(parsed.trackTags)) {
        if (Array.isArray(v) && tracks[k]) {
          const clean = Array.from(
            new Set(
              v
                .filter((x): x is string => typeof x === "string")
                .map((x) => x.trim().replace(/^#+/, ""))
                .filter(Boolean),
            ),
          );
          if (clean.length > 0) trackTags[k] = clean;
        }
      }
    }
    const tagOrder: string[] = Array.isArray(parsed.tagOrder)
      ? Array.from(
          new Set(
            parsed.tagOrder
              .filter((x): x is string => typeof x === "string")
              .map((x) => x.trim().replace(/^#+/, ""))
              .filter(Boolean),
          ),
        )
      : [];
    const parseCollections = (raw: unknown, depth = 0): Collection[] => {
      if (!Array.isArray(raw) || depth >= MAX_COLLECTION_DEPTH) return [];
      return raw
        .filter((c): c is Collection => !!c && typeof c.id === "string" && typeof c.name === "string")
        .map((c) => {
          const kids = depth + 1 < MAX_COLLECTION_DEPTH ? parseCollections(c.children, depth + 1) : [];
          return {
            id: c.id,
            name: c.name.trim() || "Collection",
            trackIds: Array.isArray(c.trackIds)
              ? Array.from(new Set(c.trackIds.filter((tid): tid is string => typeof tid === "string" && !!tracks[tid])))
              : [],
            coverPath: typeof c.coverPath === "string" && c.coverPath.trim() ? c.coverPath : undefined,
            ...(kids.length > 0 ? { children: kids } : {}),
          };
        });
    };
    const collections: Collection[] = parseCollections(parsed.collections);
    return {
      settings: mergedSettings,
      tracks,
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
      resume,
      customLyrics,
      trackTags,
      tagOrder,
      collections,
      savedAt: effectiveSavedAt,
    };
  } catch {
    return fallback;
  }
}

/** Loads and validates persisted state from `localStorage`, falling back safely on corruption. */
export function loadInitialState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return createDefaultState();
    return parsePersistedState(raw);
  } catch {
    return createDefaultState();
  }
}
