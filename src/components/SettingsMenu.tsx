import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t, type I18nKey } from "../theme/i18n";
import {
  IconCheck,
  IconChevronRight,
  IconFolderOutline,
  IconGlobe,
  IconImage,
  IconMusicNote,
  IconPalette,
  IconRefresh,
  IconRowHeight,
  IconRowWidth,
  IconScale,
  IconSunMoon,
  IconTag,
  IconTrash,
  IconWave,
} from "../theme/icons";
import { ACCENT_IDS, TAG_KEYS, type AccentId, type TrackTagKey, type UiScale } from "../types/player";
import type { ZeotropeStore } from "../state/useStore";

type SubmenuId = "accent" | "background" | "rowWidth" | "rowHeight" | "trackTags" | "uiScale" | "lang" | null;

const ACCENT_META: Record<AccentId, { label: I18nKey; light: string; dark: string }> = {
  orange: { label: "accentOrange", light: "#e88a2e", dark: "#f09336" },
  sage: { label: "accentSage", light: "#4f8f72", dark: "#63b38e" },
  slate: { label: "accentSlate", light: "#4d7ea8", dark: "#6ca0cc" },
  rose: { label: "accentRose", light: "#c75d63", dark: "#e07a80" },
  plum: { label: "accentPlum", light: "#7f6ca8", dark: "#a18ed1" },
  graphite: { label: "accentGraphite", light: "#5c6169", dark: "#a3a9b3" },
};

const TAG_LABEL_MAP: Record<TrackTagKey, I18nKey> = {
  codec: "tagCodec",
  bits: "tagBits",
  sampleRate: "tagSampleRate",
  bitrate: "tagBitrate",
  channels: "tagChannels",
  encoding: "tagEncoding",
  fileSize: "tagFileSize",
  year: "tagYear",
  genre: "tagGenre",
};

interface SettingsMenuProps {
  anchor: DOMRect;
  store: ZeotropeStore;
  onClose: () => void;
}

export function SettingsMenu({ anchor, store, onClose }: SettingsMenuProps) {
  const { settings } = store;
  const lang = settings.lang;
  const menuRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const closeSubTimer = useRef<number | null>(null);

  const [menuPos, setMenuPos] = useState({ left: anchor.right - 230, top: anchor.bottom + 6 });
  const [openSub, setOpenSub] = useState<SubmenuId>(null);
  const [subAnchor, setSubAnchor] = useState<DOMRect | null>(null);
  const [subPos, setSubPos] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.right - rect.width, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(anchor.bottom + 6, window.innerHeight - rect.height - 8));
    setMenuPos({ left, top });
  }, [anchor]);

  useLayoutEffect(() => {
    if (!openSub || !subAnchor || !subRef.current || !menuRef.current) return;
    const mRect = menuRef.current.getBoundingClientRect();
    const sRect = subRef.current.getBoundingClientRect();
    const gap = 4;
    let left = mRect.right + gap;
    // Flip left if submenu would clip past right edge
    if (left + sRect.width > window.innerWidth - 8) {
      left = Math.max(8, mRect.left - sRect.width - gap);
    }
    const top = Math.max(8, Math.min(subAnchor.top - 6, window.innerHeight - sRect.height - 8));
    setSubPos({ left, top });
  }, [openSub, subAnchor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (closeSubTimer.current) window.clearTimeout(closeSubTimer.current);
    };
  }, [onClose]);

  const cancelSubClose = () => {
    if (closeSubTimer.current) {
      window.clearTimeout(closeSubTimer.current);
      closeSubTimer.current = null;
    }
  };

  const scheduleSubClose = () => {
    cancelSubClose();
    closeSubTimer.current = window.setTimeout(() => setOpenSub(null), 160);
  };

  const enterSubTrigger = (id: SubmenuId, el: HTMLElement) => {
    cancelSubClose();
    setOpenSub(id);
    setSubAnchor(el.getBoundingClientRect());
  };

  const rowWidthBadge =
    settings.rowWidth === "short"
      ? t(lang, "rowWidthShort")
      : settings.rowWidth === "medium"
        ? t(lang, "rowWidthMedium")
        : t(lang, "rowWidthFull");

  const rowHeightBadge =
    settings.rowHeight === "short"
      ? t(lang, "rowHeightShort")
      : settings.rowHeight === "tall"
        ? t(lang, "rowHeightTall")
        : t(lang, "rowHeightMedium");

  const tagCount = settings.enabledTags.length;
  const tagBadge = tagCount === 0 ? t(lang, "tagCountOff") : lang === "zh" ? `${tagCount} 项` : `${tagCount}`;
  const activeAccentMeta = ACCENT_META[settings.accent];
  const activeAccentDot = settings.theme === "dark" ? activeAccentMeta.dark : activeAccentMeta.light;
  const bgBadge = settings.bgImageUrl ? `${settings.bgOpacity}%` : t(lang, "bgNone");

  return (
    <div
      className="menu-backdrop"
      onMouseDown={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        ref={menuRef}
        className="floating-menu"
        style={{ left: menuPos.left, top: menuPos.top, width: 236 }}
        onMouseDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="menu-item"
          onMouseEnter={() => scheduleSubClose()}
          onClick={store.toggleTheme}
        >
          <IconSunMoon size={15} dark={settings.theme === "dark"} />
          <span className="menu-item-label">{t(lang, "menuDarkMode")}</span>
          <span className={`switch-pill${settings.theme === "dark" ? " on" : ""}`}>
            <span className="switch-knob" />
          </span>
        </button>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={() => scheduleSubClose()}
          onClick={store.toggleWaveform}
        >
          <IconWave size={15} />
          <span className="menu-item-label">{t(lang, "menuWaveform")}</span>
          <span className={`switch-pill${settings.waveformEnabled ? " on" : ""}`}>
            <span className="switch-knob" />
          </span>
        </button>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={(e) => enterSubTrigger("accent", e.currentTarget)}
          onMouseLeave={scheduleSubClose}
        >
          <IconPalette size={15} />
          <span className="menu-item-label">{t(lang, "menuAccent")}</span>
          <span className="menu-item-badge">
            <span className="accent-dot" style={{ backgroundColor: activeAccentDot }} />
            <IconChevronRight size={12} />
          </span>
        </button>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={(e) => enterSubTrigger("background", e.currentTarget)}
          onMouseLeave={scheduleSubClose}
        >
          <IconImage size={15} />
          <span className="menu-item-label">{t(lang, "menuBackground")}</span>
          <span className="menu-item-badge">
            {bgBadge}
            <IconChevronRight size={12} />
          </span>
        </button>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={(e) => enterSubTrigger("rowWidth", e.currentTarget)}
          onMouseLeave={scheduleSubClose}
        >
          <IconRowWidth size={15} />
          <span className="menu-item-label">{t(lang, "menuRowWidth")}</span>
          <span className="menu-item-badge">
            {rowWidthBadge}
            <IconChevronRight size={12} />
          </span>
        </button>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={(e) => enterSubTrigger("rowHeight", e.currentTarget)}
          onMouseLeave={scheduleSubClose}
        >
          <IconRowHeight size={15} />
          <span className="menu-item-label">{t(lang, "menuRowHeight")}</span>
          <span className="menu-item-badge">
            {rowHeightBadge}
            <IconChevronRight size={12} />
          </span>
        </button>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={(e) => enterSubTrigger("trackTags", e.currentTarget)}
          onMouseLeave={scheduleSubClose}
        >
          <IconTag size={15} />
          <span className="menu-item-label">{t(lang, "menuTrackTags")}</span>
          <span className="menu-item-badge">
            {tagBadge}
            <IconChevronRight size={12} />
          </span>
        </button>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={(e) => enterSubTrigger("uiScale", e.currentTarget)}
          onMouseLeave={scheduleSubClose}
        >
          <IconScale size={15} />
          <span className="menu-item-label">{t(lang, "menuZoom")}</span>
          <span className="menu-item-badge">
            {Math.round(settings.uiScale * 100)}%
            <IconChevronRight size={12} />
          </span>
        </button>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={(e) => enterSubTrigger("lang", e.currentTarget)}
          onMouseLeave={scheduleSubClose}
        >
          <IconGlobe size={15} />
          <span className="menu-item-label">{t(lang, "menuLang")}</span>
          <span className="menu-item-badge">
            {lang === "zh" ? "中文" : "EN"}
            <IconChevronRight size={12} />
          </span>
        </button>

        <div className="menu-sep" />

        <button
          type="button"
          className="menu-item"
          onMouseEnter={() => scheduleSubClose()}
          onClick={() => {
            onClose();
            void store.importFolders();
          }}
        >
          <IconFolderOutline size={15} />
          <span className="menu-item-label">{t(lang, "menuAddFolder")}</span>
        </button>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={() => scheduleSubClose()}
          onClick={() => {
            onClose();
            void store.importFiles();
          }}
        >
          <IconMusicNote size={15} />
          <span className="menu-item-label">{t(lang, "menuAddFiles")}</span>
        </button>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={() => scheduleSubClose()}
          onClick={() => onClose()}
        >
          <IconRefresh size={15} />
          <span className="menu-item-label">{t(lang, "menuRefresh")}</span>
        </button>
      </div>

      {openSub && (
        <div
          ref={subRef}
          className="floating-menu"
          style={{ left: subPos.left, top: subPos.top, minWidth: 186 }}
          onMouseEnter={cancelSubClose}
          onMouseLeave={scheduleSubClose}
          onMouseDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          {openSub === "accent" &&
            ACCENT_IDS.map((id) => {
              const meta = ACCENT_META[id];
              const swatch = settings.theme === "dark" ? meta.dark : meta.light;
              return (
                <button
                  key={id}
                  type="button"
                  className="menu-item"
                  onClick={() => store.setAccent(id)}
                >
                  <span className="accent-dot" style={{ backgroundColor: swatch }} />
                  <span className="menu-item-label">{t(lang, meta.label)}</span>
                  {settings.accent === id && <IconCheck size={14} />}
                </button>
              );
            })}

          {openSub === "background" && (
            <>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  onClose();
                  void store.chooseBackgroundImage();
                }}
              >
                <IconImage size={14} />
                <span className="menu-item-label">{t(lang, "bgPick")}</span>
              </button>
              {settings.bgImageUrl && (
                <>
                  <div className="menu-sep" />
                  <div className="menu-slider-row">
                    <div className="menu-slider-head">
                      <span>{t(lang, "bgOpacity")}</span>
                      <span style={{ fontVariantNumeric: "tabular-nums" }}>{settings.bgOpacity}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={40}
                      value={settings.bgOpacity}
                      className="menu-slider"
                      onChange={(e) => store.setBgOpacity(Number(e.target.value))}
                    />
                  </div>
                  <div className="menu-slider-row">
                    <div className="menu-slider-head">
                      <span>{t(lang, "bgBlur")}</span>
                      <span style={{ fontVariantNumeric: "tabular-nums" }}>{settings.bgBlur}px</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={20}
                      value={settings.bgBlur}
                      className="menu-slider"
                      onChange={(e) => store.setBgBlur(Number(e.target.value))}
                    />
                  </div>
                  <div className="menu-sep" />
                  <button
                    type="button"
                    className="menu-item danger"
                    onClick={() => store.clearBackgroundImage()}
                  >
                    <IconTrash size={14} />
                    <span className="menu-item-label">{t(lang, "bgClear")}</span>
                  </button>
                </>
              )}
            </>
          )}

          {openSub === "rowWidth" &&
            ([
              ["short", "rowWidthShort"],
              ["medium", "rowWidthMedium"],
              ["full", "rowWidthFull"],
            ] as const).map(([val, key]) => (
              <button
                key={val}
                type="button"
                className="menu-item"
                onClick={() => store.setRowWidth(val)}
              >
                <span className="menu-item-label">{t(lang, key)}</span>
                {settings.rowWidth === val && <IconCheck size={14} />}
              </button>
            ))}

          {openSub === "rowHeight" &&
            ([
              ["short", "rowHeightShort"],
              ["medium", "rowHeightMedium"],
              ["tall", "rowHeightTall"],
            ] as const).map(([val, key]) => (
              <button
                key={val}
                type="button"
                className="menu-item"
                onClick={() => store.setRowHeight(val)}
              >
                <span className="menu-item-label">{t(lang, key)}</span>
                {settings.rowHeight === val && <IconCheck size={14} />}
              </button>
            ))}

          {openSub === "trackTags" && (
            <>
              {TAG_KEYS.map((key) => {
                const on = settings.enabledTags.includes(key);
                return (
                  <button
                    key={key}
                    type="button"
                    className="menu-item"
                    onClick={() => store.toggleTag(key)}
                  >
                    <span className="menu-item-label">{t(lang, TAG_LABEL_MAP[key])}</span>
                    <span className={`switch-pill${on ? " on" : ""}`}>
                      <span className="switch-knob" />
                    </span>
                  </button>
                );
              })}
              <div className="menu-sep" />
              <button
                type="button"
                className="menu-item"
                onClick={() => store.setAllTags([...TAG_KEYS])}
              >
                <span className="menu-item-label">{t(lang, "tagAllOn")}</span>
              </button>
              <button type="button" className="menu-item" onClick={() => store.setAllTags([])}>
                <span className="menu-item-label">{t(lang, "tagAllOff")}</span>
              </button>
              <button type="button" className="menu-item" onClick={store.resetTags}>
                <span className="menu-item-label">{t(lang, "tagReset")}</span>
              </button>
            </>
          )}

          {openSub === "uiScale" &&
            ([
              [0.85, "zoomCompact"],
              [1, "zoomDefault"],
              [1.15, "zoomLarge"],
              [1.3, "zoomXL"],
            ] as const).map(([val, key]) => (
              <button
                key={val}
                type="button"
                className="menu-item"
                onClick={() => store.setUiScale(val as UiScale)}
              >
                <span className="menu-item-label">{t(lang, key)}</span>
                {settings.uiScale === val && <IconCheck size={14} />}
              </button>
            ))}

          {openSub === "lang" && (
            <>
              <button type="button" className="menu-item" onClick={() => store.setLang("zh")}>
                <span className="menu-item-label">简体中文</span>
                {lang === "zh" && <IconCheck size={14} />}
              </button>
              <button type="button" className="menu-item" onClick={() => store.setLang("en")}>
                <span className="menu-item-label">English</span>
                {lang === "en" && <IconCheck size={14} />}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
