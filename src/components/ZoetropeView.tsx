import { useMemo } from "react";
import { winStartDragging } from "../lib/tauri";
import { t } from "../theme/i18n";
import { IconChevronDown, IconDiscPlaceholder } from "../theme/icons";
import type { ZeotropeStore } from "../state/useStore";
import { WindowControls } from "./WindowControls";

interface ZoetropeViewProps {
  store: ZeotropeStore;
  settingsOpen: boolean;
  onToggleSettings: (anchor: DOMRect) => void;
}

export function ZoetropeView({ store, settingsOpen, onToggleSettings }: ZoetropeViewProps) {
  const { currentTrack, lyrics, playback, settings } = store;
  const lang = settings.lang;

  // Compute active lyric timestamp so simultaneous bilingual lines highlight together
  const activeTimestamp = useMemo(() => {
    let best: number | null = null;
    for (const line of lyrics) {
      if (line.timeSec === null) continue;
      if (line.timeSec <= playback.positionSec + 0.08) {
        if (best === null || line.timeSec > best) best = line.timeSec;
      }
    }
    return best;
  }, [lyrics, playback.positionSec]);

  if (!store.zoetropeOpen) return null;

  return (
    <div className="zoetrope-overlay">
      <div
        className="zoetrope-topbar"
        onMouseDown={(e) => {
          if (e.button === 0 && !(e.target as HTMLElement).closest("button")) {
            void winStartDragging();
          }
        }}
      >
        <button
          type="button"
          className="icon-btn"
          style={{ background: "var(--zoetrope-arrow-bg)", backdropFilter: "blur(8px)" }}
          title={t(lang, "tipCloseDetails")}
          onClick={() => store.setZoetropeOpen(false)}
        >
          <IconChevronDown size={16} />
        </button>
        <WindowControls
          lang={lang}
          settingsOpen={settingsOpen}
          onToggleSettings={onToggleSettings}
        />
      </div>

      <div className="zoetrope-body">
        {/* Left ~74%: Large cover art over soft blurred backdrop */}
        <div className="zoetrope-art-pane">
          {currentTrack?.coverUrl && (
            <div
              className="zoetrope-blur-bg"
              style={{ backgroundImage: `url(${currentTrack.coverUrl})` }}
            />
          )}
          <div className="zoetrope-cover-frame">
            {currentTrack?.coverUrl ? (
              <img src={currentTrack.coverUrl} alt={currentTrack.title} />
            ) : (
              <IconDiscPlaceholder size={96} />
            )}
          </div>
        </div>

        {/* Right ~26%: Synced lyrics */}
        <div className="zoetrope-lyrics-pane">
          <div className="zoetrope-meta-head">
            <h2 className="zoetrope-title">{currentTrack?.title ?? t(lang, "idleTitle")}</h2>
            {currentTrack && (
              <p className="zoetrope-sub">
                {[currentTrack.artist, currentTrack.album].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>

          <div className="zoetrope-lyrics-scroll scroll-area">
            {lyrics.length === 0 ? (
              <span style={{ fontSize: 13, color: "var(--text-muted)" }}>{t(lang, "noLyrics")}</span>
            ) : (
              lyrics.map((line, idx) => {
                const isActive =
                  line.timeSec !== null &&
                  activeTimestamp !== null &&
                  Math.abs(line.timeSec - activeTimestamp) < 0.01;
                return (
                  <button
                    key={`${idx}_${line.timeSec ?? "p"}`}
                    type="button"
                    className={`lyric-line${isActive ? " active" : ""}`}
                    onClick={() => {
                      if (line.timeSec !== null) store.seekTo(line.timeSec);
                    }}
                  >
                    {line.text || " "}
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
