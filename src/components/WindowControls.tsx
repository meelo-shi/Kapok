/**
 * @file Right-aligned custom titlebar controls (settings popover trigger, minimize, maximize, close).
 */
import { winClose, winMinimize, winToggleMaximize } from "../lib/tauri";
import { t, type Lang } from "../theme/i18n";
import { IconClose, IconGear, IconWinMax, IconWinMin } from "../theme/icons";

interface WindowControlsProps {
  lang: Lang;
  settingsOpen: boolean;
  onToggleSettings: (anchor: DOMRect) => void;
}

export function WindowControls({ lang, settingsOpen, onToggleSettings }: WindowControlsProps) {
  return (
    <div className="topbar-right">
      <button
        type="button"
        className={`icon-btn settings-gear-btn${settingsOpen ? " accent-active" : ""}`}
        title={t(lang, "tipSettings")}
        aria-label={t(lang, "tipSettings")}
        onClick={(e) => onToggleSettings(e.currentTarget.getBoundingClientRect())}
      >
        <IconGear size={16} />
      </button>
      <button
        type="button"
        className="win-btn"
        title={t(lang, "tipMin")}
        aria-label={t(lang, "tipMin")}
        onClick={() => void winMinimize()}
      >
        <IconWinMin size={12} />
      </button>
      <button
        type="button"
        className="win-btn"
        title={t(lang, "tipMax")}
        aria-label={t(lang, "tipMax")}
        onClick={() => void winToggleMaximize()}
      >
        <IconWinMax size={11} />
      </button>
      <button
        type="button"
        className="win-btn close"
        title={t(lang, "tipClose")}
        aria-label={t(lang, "tipClose")}
        onClick={() => void winClose()}
      >
        <IconClose size={12} />
      </button>
    </div>
  );
}
