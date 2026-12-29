/**
 * @file Core TypeScript domain types for Kapok tracks, folder trees, playlists, lyrics,
 * playback state, user settings, and context menu entries.
 */
import type { ReactNode } from "react";
import type { Lang } from "../theme/i18n";

export type ThemeMode = "light" | "dark";
export type AccentId = "orange" | "sage" | "slate" | "rose" | "plum" | "graphite";
export const ACCENT_IDS: AccentId[] = ["orange", "sage", "slate", "rose", "plum", "graphite"];
export type PlaybackMode = "sequential" | "repeat_one" | "shuffle";
export type RowWidthMode = "short" | "medium" | "full";
export type RowHeightMode = "short" | "medium" | "tall";
export type PlaylistViewMode = "list" | "gallery";
export type UiScale = 0.85 | 1 | 1.15 | 1.3;

export const TAG_KEYS = [
  "codec",
  "bits",
  "sampleRate",
  "bitrate",
  "channels",
  "fileSize",
  "year",
] as const;

export type TrackTagKey = (typeof TAG_KEYS)[number];
export const DEFAULT_TRACK_TAGS: TrackTagKey[] = ["codec", "bits"];

export interface Track {
  id: string;
  path: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  codec?: string;
  bits?: number;
  sampleRate?: number;
  bitrate?: number;
  channels?: number;
  encodingProfile?: string;
  isLossless?: boolean;
  fileSizeBytes?: number;
  year?: number;
  genre?: string;
  coverPath?: string;
  coverUrl?: string;
}

export interface FolderGroup {
  id: string;
  name: string;
  path: string;
  trackIds: string[];
  subfolders?: FolderGroup[];
}

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
}

export interface Collection {
  id: string;
  name: string;
  trackIds: string[];
  coverPath?: string;
  coverUrl?: string;
  children?: Collection[];
}

export interface LyricLine {
  timeSec: number | null;
  text: string;
}

export interface PlaybackState {
  currentTrackId: string | null;
  currentPlaylistId: string | null;
  currentPlaylistIndex: number | null;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  volume: number; // 0..1 linear
  muted: boolean;
  mode: PlaybackMode;
  waveformPeaks: number[] | null;
}

export interface ResumeState {
  trackId: string;
  playlistId: string | null;
  playlistIndex: number | null;
  positionSec: number;
}

export interface AppSettings {
  theme: ThemeMode;
  accent: AccentId;
  bgImagePath: string | null;
  bgImageUrl?: string;
  bgOpacity: number; // 0..40 (%)
  bgBlur: number; // 0..20 (px)
  windowOpacity: number; // 60..100 (%)
  customCssEnabled: boolean;
  lang: Lang;
  waveformEnabled: boolean;
  closeToTray: boolean;
  playlistViewMode: PlaylistViewMode;
  rowWidth: RowWidthMode;
  rowHeight: RowHeightMode;
  enabledTags: TrackTagKey[];
  showCustomTags: boolean;
  uiScale: UiScale;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
}

export interface TrackTagsDetail {
  title: string;
  artist: string;
  album: string;
  composer: string;
  year: number | null;
  comment: string;
  hasLyrics: boolean;
  hasEmbeddedCover: boolean;
}

export interface TrackTagUpdate {
  title: string;
  artist: string;
  album: string;
  composer: string;
  year: number | null;
  comment: string;
  lyricsFilePath?: string | null;
  coverImagePath?: string | null;
}

export interface ContextMenuEntry {
  id: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  icon?: ReactNode;
  children?: ContextMenuEntry[];
  onClick?: () => void;
}
