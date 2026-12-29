/**
 * @file Floating settings popover and cascading submenus for theme, accent, custom background,
 * waveform toggle, playlist density/tags, UI scale, language, and library import/refresh actions.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { t, type I18nKey } from "../theme/i18n";
import {
  IconCheck,
  IconChevronRight,
  IconFolderOutline,
  IconGalleryGrid,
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
  IconTray,
  IconWave,
} from "../theme/icons";
import { ACCENT_IDS, TAG_KEYS, type AccentId, type TrackTagKey, type UiScale } from "../types/player";
import type { PlayerStore } from "../state/useStore";

type SubmenuId =
  | "accent"
  | "background"
  | "customCss"
  | "rowWidth"
  | "rowHeight"
  | "trackTags"
  | "uiScale"
  | "librarySources"
  | null;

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
  fileSize: "tagFileSize",
  year: "tagYear",
};

interface ChoiceOption<T> {
  value: T;
  label: string;
}

function ChoiceList<T extends string | number>({
  options,
  activeValue,
  onSelect,
}: {
  options: readonly ChoiceOption<T>[];
  activeValue: T;
  onSelect: (value: T) => void;
}) {
  return (
    <>
      {options.map((opt) => (
        <button
          key={String(opt.value)}
          type="button"
          className="menu-item"
          onClick={() => onSelect(opt.value)}
        >
          <span className="menu-item-label">{opt.label}</span>
          {activeValue === opt.value && <IconCheck size={14} />}
        </button>
      ))}
    </>
  );
}

interface SettingsMenuProps {
  anchor: DOMRect;
  store: PlayerStore;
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

  const renderSubTrigger = (id: Exclude<SubmenuId, null>, icon: ReactNode, label: string, badge: ReactNode) => (
    <button
      key={id}
      type="button"
      className="menu-item"
      aria-haspopup="menu"
      aria-expanded={openSub === id}
      onMouseEnter={(e) => enterSubTrigger(id, e.currentTarget)}
      onMouseLeave={scheduleSubClose}
      onClick={(e) => {
        cancelSubClose();
        if (openSub === id) setOpenSub(null);
        else enterSubTrigger(id, e.currentTarget);
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          enterSubTrigger(id, e.currentTarget);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          setOpenSub(null);
        }
      }}
    >
      {icon}
      <span className="menu-item-label">{label}</span>
      <span className="menu-item-badge">
        {badge}
        <IconChevronRight size={12} />
      </span>
    </button>
  );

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
  const bgBadge = settings.bgImageUrl
    ? `${settings.bgOpacity}%`
    : settings.windowOpacity < 100
      ? `${settings.windowOpacity}%`
      : t(lang, "bgNone");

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
        style={{ left: menuPos.left, top: menuPos.top, width: 248 }}
        onMouseDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
        onScroll={() => setOpenSub(null)}
      >
        <div className="menu-section-label">{t(lang, "secAppearance")}</div>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={scheduleSubClose}
          onClick={store.toggleTheme}
        >
          <IconSunMoon size={15} dark={settings.theme === "dark"} />
          <span className="menu-item-label">{t(lang, "menuDarkMode")}</span>
          <span className={`switch-pill${settings.theme === "dark" ? " on" : ""}`}>
            <span className="switch-knob" />
          </span>
        </button>

        {renderSubTrigger(
          "accent",
          <IconPalette size={15} />,
          t(lang, "menuAccent"),
          <span className="accent-dot" style={{ background: activeAccentDot }} />,
        )}
        {renderSubTrigger("background", <IconImage size={15} />, t(lang, "menuBackground"), bgBadge)}
        {renderSubTrigger(
          "customCss",
          <IconPalette size={15} />,
          t(lang, "menuCustomCss"),
          settings.customCssEnabled ? t(lang, "customCssOn") : t(lang, "customCssOff"),
        )}

        <div className="menu-sep" />
        <div className="menu-section-label">{t(lang, "secView")}</div>

        <div className="menu-item menu-item-static" onMouseEnter={scheduleSubClose}>
          <IconGalleryGrid size={15} />
          <span className="menu-item-label">{t(lang, "menuViewMode")}</span>
          <div className="segmented-toggle" role="radiogroup" aria-label={t(lang, "menuViewMode")}>
            <button
              type="button"
              role="radio"
              aria-checked={settings.playlistViewMode === "list"}
              className={`seg-opt${settings.playlistViewMode === "list" ? " active" : ""}`}
              onClick={() => store.setPlaylistViewMode("list")}
            >
              {t(lang, "viewModeList")}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={settings.playlistViewMode === "gallery"}
              className={`seg-opt${settings.playlistViewMode === "gallery" ? " active" : ""}`}
              onClick={() => store.setPlaylistViewMode("gallery")}
            >
              {t(lang, "viewModeGallery")}
            </button>
          </div>
        </div>

        {renderSubTrigger("rowWidth", <IconRowWidth size={15} />, t(lang, "menuRowWidth"), rowWidthBadge)}
        {renderSubTrigger("rowHeight", <IconRowHeight size={15} />, t(lang, "menuRowHeight"), rowHeightBadge)}
        <button
          type="button"
          className="menu-item"
          onMouseEnter={scheduleSubClose}
          onClick={store.toggleShowCustomTags}
        >
          <IconTag size={15} />
          <span className="menu-item-label">{t(lang, "customTagsTitle")}</span>
          <span className={`switch-pill${settings.showCustomTags ? " on" : ""}`}>
            <span className="switch-knob" />
          </span>
        </button>
        {renderSubTrigger("trackTags", <IconTag size={15} />, t(lang, "menuTrackTags"), tagBadge)}

        <div className="menu-sep" />
        <div className="menu-section-label">{t(lang, "secGeneral")}</div>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={scheduleSubClose}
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
          onMouseEnter={scheduleSubClose}
          onClick={store.toggleCloseToTray}
        >
          <IconTray size={15} />
          <span className="menu-item-label">{t(lang, "menuCloseToTray")}</span>
          <span className={`switch-pill${settings.closeToTray ? " on" : ""}`}>
            <span className="switch-knob" />
          </span>
        </button>

        {renderSubTrigger(
          "uiScale",
          <IconScale size={15} />,
          t(lang, "menuZoom"),
          `${Math.round(settings.uiScale * 100)}%`,
        )}

        <div className="menu-item menu-item-static" onMouseEnter={scheduleSubClose}>
          <IconGlobe size={15} />
          <span className="menu-item-label">{t(lang, "menuLang")}</span>
          <div className="segmented-toggle" role="radiogroup" aria-label={t(lang, "menuLang")}>
            <button
              type="button"
              role="radio"
              aria-checked={lang === "zh"}
              className={`seg-opt${lang === "zh" ? " active" : ""}`}
              onClick={() => store.setLang("zh")}
            >
              中文
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={lang === "en"}
              className={`seg-opt${lang === "en" ? " active" : ""}`}
              onClick={() => store.setLang("en")}
            >
              EN
            </button>
          </div>
        </div>

        <div className="menu-sep" />
        <div className="menu-section-label">{t(lang, "secLibrary")}</div>

        <button
          type="button"
          className="menu-item"
          onMouseEnter={scheduleSubClose}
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
          onMouseEnter={scheduleSubClose}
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
          onMouseEnter={scheduleSubClose}
          onClick={() => {
            onClose();
            void store.refreshLibrary();
          }}
        >
          <IconRefresh size={15} />
          <span className="menu-item-label">{t(lang, "menuRefresh")}</span>
        </button>

        {renderSubTrigger(
          "librarySources",
          <IconFolderOutline size={15} />,
          t(lang, "menuLibrarySources"),
          store.folders.length > 0 ? String(store.folders.length) : t(lang, "bgNone"),
        )}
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
                <button key={id} type="button" className="menu-item" onClick={() => store.setAccent(id)}>
                  <span className="accent-dot" style={{ background: swatch }} />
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
              <div className="menu-sep" />
              <div className="menu-slider-row">
                <div className="menu-slider-head">
                  <span>{t(lang, "windowOpacity")}</span>
                  <span style={{ fontVariantNumeric: "tabular-nums" }}>{settings.windowOpacity}%</span>
                </div>
                <input
                  type="range"
                  min={60}
                  max={100}
                  value={settings.windowOpacity}
                  className="menu-slider"
                  onChange={(e) => store.setWindowOpacity(Number(e.target.value))}
                />
              </div>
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

          {openSub === "customCss" && (
            <>
              <button type="button" className="menu-item" onClick={store.toggleCustomCss}>
                <span className="menu-item-label">{t(lang, "customCssEnable")}</span>
                <span className={`switch-pill${settings.customCssEnabled ? " on" : ""}`}>
                  <span className="switch-knob" />
                </span>
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => void store.openCustomCssFile()}
              >
                <span className="menu-item-label">{t(lang, "customCssEdit")}</span>
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={store.reloadCustomCss}
              >
                <IconRefresh size={14} />
                <span className="menu-item-label">{t(lang, "customCssReload")}</span>
              </button>
            </>
          )}

          {openSub === "rowWidth" && (
            <ChoiceList
              activeValue={settings.rowWidth}
              onSelect={store.setRowWidth}
              options={[
                { value: "short", label: t(lang, "rowWidthShort") },
                { value: "medium", label: t(lang, "rowWidthMedium") },
                { value: "full", label: t(lang, "rowWidthFull") },
              ]}
            />
          )}

          {openSub === "rowHeight" && (
            <ChoiceList
              activeValue={settings.rowHeight}
              onSelect={store.setRowHeight}
              options={[
                { value: "short", label: t(lang, "rowHeightShort") },
                { value: "medium", label: t(lang, "rowHeightMedium") },
                { value: "tall", label: t(lang, "rowHeightTall") },
              ]}
            />
          )}

          {openSub === "trackTags" && (
            <>
              {TAG_KEYS.map((key) => {
                const on = settings.enabledTags.includes(key);
                return (
                  <button key={key} type="button" className="menu-item" onClick={() => store.toggleTag(key)}>
                    <span className="menu-item-label">{t(lang, TAG_LABEL_MAP[key])}</span>
                    <span className={`switch-pill${on ? " on" : ""}`}>
                      <span className="switch-knob" />
                    </span>
                  </button>
                );
              })}
              <div className="menu-sep" />
              <button type="button" className="menu-item" onClick={() => store.setAllTags([...TAG_KEYS])}>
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

          {openSub === "uiScale" && (
            <ChoiceList
              activeValue={settings.uiScale}
              onSelect={(v) => store.setUiScale(v as UiScale)}
              options={[
                { value: 0.85, label: t(lang, "zoomCompact") },
                { value: 1, label: t(lang, "zoomDefault") },
                { value: 1.15, label: t(lang, "zoomLarge") },
                { value: 1.3, label: t(lang, "zoomXL") },
              ]}
            />
          )}

          {openSub === "librarySources" && (
            <>
              {store.folders.length === 0 ? (
                <div className="menu-item menu-item-static" style={{ color: "var(--text-muted)" }}>
                  <span className="menu-item-label">{t(lang, "librarySourcesEmpty")}</span>
                </div>
              ) : (
                store.folders.map((folder) => (
                  <div
                    key={folder.id}
                    className="menu-item menu-item-static"
                    title={folder.path}
                    style={{ gap: 8 }}
                  >
                    <IconFolderOutline size={14} />
                    <span className="menu-item-label" style={{ maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {folder.name}
                    </span>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 22, height: 22, color: "var(--danger)" }}
                      title={t(lang, "menuRemoveFromLib")}
                      onClick={() => store.removeFolder(folder.id)}
                    >
                      <IconTrash size={12} />
                    </button>
                  </div>
                ))
              )}
            </>
          )}

        </div>
      )}
    </div>
  );
}
