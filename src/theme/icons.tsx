/**
 * @file Minimal inline SVG icon set for Kapok UI controls, menus, and playback modes.
 */
import type { PlaybackMode } from "../types/player";

interface IconProps {
  size?: number;
  className?: string;
}

export function IconSearch({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className={className}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.2 4.2" />
    </svg>
  );
}

export function IconSidebarToggle({ size = 16, collapsed = false }: IconProps & { collapsed?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
      <rect x="3" y="4.5" width="18" height="15" rx="2.8" />
      <line x1="9.2" y1="4.5" x2="9.2" y2="19.5" />
      {!collapsed && <rect x="4.5" y="6" width="3.5" height="12" rx="1" fill="currentColor" opacity="0.28" stroke="none" />}
    </svg>
  );
}

export function IconGear({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round">
      <path d="M10.4 3h3.2l.55 2.45a7.2 7.2 0 0 1 1.95 1.13l2.38-.75 1.6 2.77-1.83 1.72a7.3 7.3 0 0 1 0 2.26l1.83 1.72-1.6 2.77-2.38-.75a7.2 7.2 0 0 1-1.95 1.13L13.6 21h-3.2l-.55-2.45a7.2 7.2 0 0 1-1.95-1.13l-2.38.75-1.6-2.77 1.83-1.72a7.3 7.3 0 0 1 0-2.26L3.92 9.7l1.6-2.77 2.38.75a7.2 7.2 0 0 1 1.95-1.13L10.4 3z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export function IconSunMoon({ size = 16, dark = false }: IconProps & { dark?: boolean }) {
  if (dark) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
        <circle cx="12" cy="12" r="4.2" />
        <path d="M12 2.8v2.2M12 19v2.2M4.8 4.8l1.6 1.6M17.6 17.6l1.6 1.6M2.8 12H5M19 12h2.2M4.8 19.2l1.6-1.6M17.6 6.4l1.6-1.6" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <path d="M20.2 14.3A8.2 8.2 0 0 1 9.7 3.8a8.4 8.4 0 1 0 10.5 10.5z" />
    </svg>
  );
}

export function IconWinMin({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35">
      <line x1="2.5" y1="8" x2="13.5" y2="8" />
    </svg>
  );
}

export function IconWinMax({ size = 12 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35">
      <rect x="2.8" y="2.8" width="10.4" height="10.4" rx="1" />
    </svg>
  );
}

export function IconClose({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
    </svg>
  );
}

export function IconPlus({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round">
      <path d="M8 2.8v10.4M2.8 8h10.4" />
    </svg>
  );
}

export function IconHeart({ size = 15, filled = false }: IconProps & { filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M12 20.2s-7.2-4.6-9.1-8.8C1.2 7.8 3.6 4.2 7.3 4.2c2.1 0 3.7 1.1 4.7 2.6 1-1.5 2.6-2.6 4.7-2.6 3.7 0 6.1 3.6 4.4 7.2-1.9 4.2-9.1 8.8-9.1 8.8z" />
    </svg>
  );
}

export function IconPlay({ size = 18 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" style={{ transform: "translateX(1px)" }}>
      <path d="M6.8 4.8l12.4 7.2-12.4 7.2V4.8z" />
    </svg>
  );
}

export function IconPause({ size = 18 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <rect x="6.5" y="5" width="4" height="14" rx="1.2" />
      <rect x="13.5" y="5" width="4" height="14" rx="1.2" />
    </svg>
  );
}

export function IconPrev({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <rect x="5" y="5.5" width="2.4" height="13" rx="1" />
      <path d="M18.6 5.8L9.2 12l9.4 6.2V5.8z" />
    </svg>
  );
}

export function IconNext({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <rect x="16.6" y="5.5" width="2.4" height="13" rx="1" />
      <path d="M5.4 5.8L14.8 12l-9.4 6.2V5.8z" />
    </svg>
  );
}

/** 3-mode playback glyph (sequential loop, repeat one, shuffle). */
export function IconPlaybackMode({ mode, size = 16 }: IconProps & { mode: PlaybackMode }) {
  if (mode === "repeat_one") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4.5 11.2V9.8A3.8 3.8 0 0 1 8.3 6h9.6" />
        <path d="M15.4 3.5L18.2 6l-2.8 2.5" />
        <path d="M19.5 12.8v1.4a3.8 3.8 0 0 1-3.8 3.8H6.1" />
        <path d="M8.6 15.5L5.8 18l2.8 2.5" />
        <text x="12" y="14.9" textAnchor="middle" fill="currentColor" stroke="none" fontSize="8.2" fontWeight="700" fontFamily="system-ui, sans-serif">
          1
        </text>
      </svg>
    );
  }
  if (mode === "shuffle") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3.8 7h3.8l8.8 10h3.8" />
        <path d="M3.8 17h3.8l2.5-2.8M13.9 9.8L16.4 7h3.8" />
        <path d="M17.8 4.6L20.5 7l-2.7 2.4" />
        <path d="M17.8 14.6L20.5 17l-2.7 2.4" />
      </svg>
    );
  }
  // sequential (list loop semantics): two parallel single-hook right arrows
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.2 8.2h15.2l-3.3-3" />
      <path d="M4.2 15.8h15.2l-3.3 3" />
    </svg>
  );
}

export function IconVolume({ size = 16, muted = false }: IconProps & { muted?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 9.5h3.6L12.5 5v14l-4.9-4.5H4V9.5z" fill="currentColor" stroke="none" />
      {muted ? (
        <path d="M16.2 9.2l4.8 5.6M21 9.2l-4.8 5.6" />
      ) : (
        <>
          <path d="M16.2 9.2a4.6 4.6 0 0 1 0 5.6" />
          <path d="M18.9 6.6a8 8 0 0 1 0 10.8" />
        </>
      )}
    </svg>
  );
}

export function IconFolder({ size = 18 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <path d="M3.5 6.8A2.3 2.3 0 0 1 5.8 4.5h3.8c.7 0 1.3.3 1.7.8l1.2 1.4h5.7a2.3 2.3 0 0 1 2.3 2.3v8.2a2.3 2.3 0 0 1-2.3 2.3H5.8a2.3 2.3 0 0 1-2.3-2.3V6.8z" />
    </svg>
  );
}

export function IconFolderOutline({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round">
      <path d="M3.5 7A2 2 0 0 1 5.5 5h4l1.8 2H18.5a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7z" />
    </svg>
  );
}

export function IconMusicNote({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 17.5V6.5l10-2v11" />
      <circle cx="6.8" cy="17.8" r="2.2" fill="currentColor" stroke="none" />
      <circle cx="16.8" cy="15.8" r="2.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconReplacePlay({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M4.5 7l6.8 5-6.8 5V7z" fill="currentColor" stroke="none" />
      <path d="M13.5 7.5h7M13.5 12h7M13.5 16.5h5" />
    </svg>
  );
}

export function IconChevronDown({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3.5 6l4.5 4.5L12.5 6" />
    </svg>
  );
}

export function IconChevronLeft({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 3.5L5.5 8 10 12.5" />
    </svg>
  );
}

export function IconChevronRight({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 3.5l4.5 4.5L6 12.5" />
    </svg>
  );
}

export function IconWave({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="currentColor">
      <rect x="2.2" y="8" width="2.2" height="4" rx="1.1" />
      <rect x="6" y="4.5" width="2.2" height="11" rx="1.1" />
      <rect x="9.8" y="6.2" width="2.2" height="7.6" rx="1.1" />
      <rect x="13.6" y="3.2" width="2.2" height="13.6" rx="1.1" />
      <rect x="17.2" y="7.5" width="1.8" height="5" rx="0.9" />
    </svg>
  );
}

export function IconRowWidth({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 10h14M6 7l-3 3 3 3M14 7l3 3-3 3" />
    </svg>
  );
}

export function IconRowHeight({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 3v14M7 6l3-3 3 3M7 14l3 3 3-3" />
    </svg>
  );
}

export function IconTag({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinejoin="round">
      <path d="M2.5 10l4.6-4.8h9.6a1.2 1.2 0 0 1 1.2 1.2v7.2a1.2 1.2 0 0 1-1.2 1.2H7.1L2.5 10z" />
      <circle cx="7.6" cy="10" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconScale({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.5 15.5l11-11M11 4.5h4.5V9M9 15.5H4.5V11" />
    </svg>
  );
}

export function IconGlobe({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.45">
      <circle cx="10" cy="10" r="7.2" />
      <ellipse cx="10" cy="10" rx="3.4" ry="7.2" />
      <line x1="2.8" y1="10" x2="17.2" y2="10" />
    </svg>
  );
}

export function IconRefresh({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16.2 8.2a6.4 6.4 0 1 0 .2 4.3" />
      <path d="M16.6 4.4v3.9h-3.9" />
    </svg>
  );
}

export function IconCheck({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 8.4l3.2 3.2L13 4.8" />
    </svg>
  );
}

export function IconTrash({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.2 5.8h11.6M7.6 5.8V4.2h4.8v1.6M5.8 5.8l.9 10h6.6l.9-10" />
    </svg>
  );
}

export function IconDiscPlaceholder({ size = 22 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="14" cy="14" r="9.5" />
      <circle cx="14" cy="14" r="3" />
    </svg>
  );
}

export function IconPalette({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
      <path d="M10 2.6a7.4 7.4 0 0 0 0 14.8c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.4-.6-.4-1 0-.9.7-1.6 1.6-1.6h1.7a3.2 3.2 0 0 0 3.2-3.2C17.4 5.2 14.1 2.6 10 2.6z" />
      <circle cx="6.7" cy="9.2" r="1" fill="currentColor" stroke="none" />
      <circle cx="9.2" cy="6.4" r="1" fill="currentColor" stroke="none" />
      <circle cx="12.8" cy="6.8" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconImage({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2.6" y="3.6" width="14.8" height="12.8" rx="2.2" />
      <circle cx="7" cy="7.8" r="1.3" fill="currentColor" stroke="none" />
      <path d="M3.2 14l4.1-3.9 3.1 2.9 2.6-2.4 3.8 3.6" />
    </svg>
  );
}

export function IconGalleryGrid({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
      <rect x="3" y="3" width="5.8" height="5.8" rx="1.4" />
      <rect x="11.2" y="3" width="5.8" height="5.8" rx="1.4" />
      <rect x="3" y="11.2" width="5.8" height="5.8" rx="1.4" />
      <rect x="11.2" y="11.2" width="5.8" height="5.8" rx="1.4" />
    </svg>
  );
}

export function IconTray({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2.8" y="3.5" width="14.4" height="13" rx="2.2" />
      <line x1="2.8" y1="12.5" x2="17.2" y2="12.5" />
      <circle cx="13.8" cy="14.5" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconArrowUp({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 12.5V3.5M4 7.5L8 3.5l4 4" />
    </svg>
  );
}

export function IconArrowDown({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 3.5v9M4 8.5l4 4 4-4" />
    </svg>
  );
}

export function IconLyrics({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 5.5h12M4 10h9.5M4 14.5h6.5" />
    </svg>
  );
}

export function IconEdit({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13.8 3.6l2.6 2.6-9.2 9.2-3.4.8.8-3.4 9.2-9.2z" />
    </svg>
  );
}

export function IconSpectrum({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <path d="M3 15V10M6.5 15V6.5M10 15V4M13.5 15V8M17 15V11.5" />
    </svg>
  );
}
