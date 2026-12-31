/**
 * @file Safe Tauri v2 bridge wrapping window controls, native file/folder/image dialogs,
 * `asset://` URL conversion, event subscriptions, and typed backend IPC commands.
 *
 * All helpers degrade gracefully to no-ops / `null` when running in a plain browser preview
 * outside Tauri.
 */
import type { LyricLine, Track, TrackTagUpdate, TrackTagsDetail } from "../types/player";

export interface FolderTreeDto {
  name: string;
  path: string;
  trackIds: string[];
  subfolders: FolderTreeDto[];
}

export interface PlayerStatus {
  available: boolean;
  loadedFrom: string | null;
  error: string | null;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function toAssetUrl(filePath?: string | null): Promise<string | undefined> {
  if (!filePath) return undefined;
  if (!isTauri()) return filePath;
  const { convertFileSrc } = await import("@tauri-apps/api/core");
  return convertFileSrc(filePath);
}

async function getWindow() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

export async function winMinimize(): Promise<void> {
  if (!isTauri()) return;
  const win = await getWindow();
  await win.minimize();
}

export async function winToggleMaximize(): Promise<void> {
  if (!isTauri()) return;
  const win = await getWindow();
  await win.toggleMaximize();
}

export async function winToggleFullscreen(): Promise<void> {
  if (!isTauri()) {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    } else {
      await document.documentElement.requestFullscreen().catch(() => {});
    }
    return;
  }
  const win = await getWindow();
  const fs = await win.isFullscreen();
  await win.setFullscreen(!fs);
}

export async function winClose(): Promise<void> {
  if (!isTauri()) return;
  const win = await getWindow();
  await win.close();
}

export async function winStartDragging(): Promise<void> {
  if (!isTauri()) return;
  const win = await getWindow();
  await win.startDragging();
}

export async function pickFoldersDialog(): Promise<string[]> {
  if (!isTauri()) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({ directory: true, multiple: true });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickFilesDialog(): Promise<string[]> {
  if (!isTauri()) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: true,
    filters: [
      {
        name: "Audio",
        extensions: [
          "flac",
          "mp3",
          "m4a",
          "aac",
          "alac",
          "opus",
          "ogg",
          "wav",
          "aiff",
          "ape",
          "wv",
          "dsf",
          "dff",
          "mpc",
          "shn",
          "wma",
        ],
      },
    ],
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickImageDialog(): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    filters: [
      {
        name: "Image",
        extensions: ["jpg", "jpeg", "png", "webp"],
      },
    ],
  });
  if (!selected) return null;
  return Array.isArray(selected) ? selected[0] ?? null : selected;
}

export async function pickLyricsDialog(): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    filters: [
      {
        name: "Lyrics",
        extensions: ["lrc", "txt"],
      },
    ],
  });
  if (!selected) return null;
  return Array.isArray(selected) ? selected[0] ?? null : selected;
}

async function invokeSafe<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauri()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<T>(cmd, args);
  } catch (err) {
    console.warn(`[tauri:${cmd}]`, err);
    return null;
  }
}

export async function listenEvent<T>(name: string, handler: (payload: T) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(name, (event) => handler(event.payload));
}

/** Typed façade over Rust `#[tauri::command]` handlers defined in `src-tauri/src/lib.rs`. */
export const backend = {
  playerStatus: () => invokeSafe<PlayerStatus>("player_status"),
  scanPaths: (paths: string[]) =>
    invokeSafe<{ tracks: Track[]; folderName?: string | null; folderTrees?: FolderTreeDto[] }>("scan_paths", {
      paths,
    }),
  readTrackTags: (path: string) => invokeSafe<TrackTagsDetail>("read_track_tags", { path }),
  saveTrackTags: async (
    path: string,
    update: TrackTagUpdate,
  ): Promise<{ track: Track | null; error: string | null }> => {
    if (!isTauri()) return { track: null, error: "Not running in desktop app" };
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const track = await invoke<Track>("save_track_tags", { path, update });
      return { track, error: null };
    } catch (err) {
      const message = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
      return { track: null, error: message };
    }
  },
  moveTrackToFolder: async (
    sourcePath: string,
    targetDir: string,
  ): Promise<{ newPath: string | null; error: string | null }> => {
    if (!isTauri()) return { newPath: null, error: "Not running in desktop app" };
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const newPath = await invoke<string>("move_track_to_folder", { sourcePath, targetDir });
      return { newPath, error: null };
    } catch (err) {
      const message = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
      return { newPath: null, error: message };
    }
  },
  loadTrack: async (
    path: string,
    startSec?: number,
    paused?: boolean,
  ): Promise<{ ok: boolean; error: string | null }> => {
    if (!isTauri()) return { ok: false, error: "Not running in desktop app" };
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke<void>("player_load", { path, startSec, paused });
      return { ok: true, error: null };
    } catch (err) {
      const message = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
      return { ok: false, error: message };
    }
  },
  playPause: (playing: boolean) => invokeSafe<void>("player_set_paused", { paused: !playing }),
  seek: (positionSec: number) => invokeSafe<void>("player_seek", { positionSec }),
  setVolume: (volumeDb: number, muted: boolean) =>
    invokeSafe<void>("player_set_volume", { volumeDb, muted }),
  getWaveform: (path: string) => invokeSafe<number[] | null>("get_waveform_peaks", { path }),
  getLyrics: (path: string) => invokeSafe<LyricLine[]>("get_track_lyrics", { path }),
  getLyricsFromFile: (path: string) => invokeSafe<LyricLine[]>("get_lyrics_from_file", { path }),
  setNowPlayingTitle: (title: string | null) =>
    invokeSafe<void>("set_now_playing_title", { title }),
  loadAppState: () => invokeSafe<string | null>("load_app_state"),
  saveAppState: (json: string) => invokeSafe<void>("save_app_state", { json }),
  loadResumeState: () => invokeSafe<string | null>("load_resume_state"),
  saveResumeState: (json: string) => invokeSafe<void>("save_resume_state", { json }),
  takePendingOpenPaths: () => invokeSafe<string[]>("take_pending_open_paths"),
  setCloseToTray: (enabled: boolean) => invokeSafe<void>("set_close_to_tray", { enabled }),
  watchLibraryFolders: (paths: string[]) => invokeSafe<void>("watch_library_folders", { paths }),
  setTrayLang: (lang: string) => invokeSafe<void>("set_tray_lang", { lang }),
  quitApp: () => invokeSafe<void>("quit_app"),
  revealInFileManager: (path: string) => invokeSafe<void>("reveal_in_file_manager", { path }),
  prepareBackground: (path: string) => invokeSafe<string>("prepare_background_image", { path }),
  saveBackgroundData: (sourcePath: string, bytes: number[]) =>
    invokeSafe<string>("save_background_data", { sourcePath, bytes }),
  readCustomCss: () => invokeSafe<string>("read_custom_css"),
  openCustomCss: () => invokeSafe<string>("open_custom_css"),
  cacheCollectionCover: (sourcePath: string) =>
    invokeSafe<string>("cache_collection_cover", { sourcePath }),
  deleteTrackFile: async (
    path: string,
    stopPlayback: boolean,
  ): Promise<{ ok: boolean; error: string | null }> => {
    if (!isTauri()) return { ok: false, error: "Not running in desktop app" };
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke<void>("delete_track_file", { path, stopPlayback });
      return { ok: true, error: null };
    } catch (err) {
      const message = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
      return { ok: false, error: message };
    }
  },
  setThemeIcon: (theme: "light" | "dark") =>
    invokeSafe<void>("set_theme_icon", { theme }),
};
