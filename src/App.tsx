/**
 * @file Root application shell composing the custom frameless titlebar, sidebar library,
 * playlist workspace, Now Playing detail overlay, bottom player bar, and global shortcut / drag-drop
 * listeners.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { isTauri, winStartDragging, winToggleMaximize } from "./lib/tauri";
import { t } from "./theme/i18n";
import { IconSidebarToggle } from "./theme/icons";
import type { ContextMenuEntry, Track } from "./types/player";
import { usePlayerStore } from "./state/useStore";
import { ContextMenu } from "./components/ContextMenu";
import { PlayerBar } from "./components/PlayerBar";
import { PlaylistTabs } from "./components/PlaylistTabs";
import { PlaylistView } from "./components/PlaylistView";
import { SettingsMenu } from "./components/SettingsMenu";
import { Sidebar } from "./components/Sidebar";
import { SpectrogramModal } from "./components/SpectrogramModal";
import { TagEditorModal } from "./components/TagEditorModal";
import { WindowControls } from "./components/WindowControls";
import { NowPlayingView } from "./components/NowPlayingView";

interface MenuPopup {
  x: number;
  y: number;
  entries: ContextMenuEntry[];
}

export function App() {
  const store = usePlayerStore();
  const { settings } = store;
  const lang = settings.lang;

  const [settingsAnchor, setSettingsAnchor] = useState<DOMRect | null>(null);
  const [ctxMenu, setCtxMenu] = useState<MenuPopup | null>(null);
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null);
  const [spectrogramTrackId, setSpectrogramTrackId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const openContextMenu = useCallback((x: number, y: number, entries: ContextMenuEntry[]) => {
    setSettingsAnchor(null);
    setCtxMenu({ x, y, entries });
  }, []);

  const openTagEditor = useCallback((tr: Track) => {
    setCtxMenu(null);
    setSettingsAnchor(null);
    setSpectrogramTrackId(null);
    setEditingTrackId(tr.id);
  }, []);

  const openSpectrogram = useCallback((tr: Track) => {
    setCtxMenu(null);
    setSettingsAnchor(null);
    setEditingTrackId(null);
    setSpectrogramTrackId(tr.id);
  }, []);

  const toggleSettings = useCallback((anchor: DOMRect) => {
    setCtxMenu(null);
    setSettingsAnchor((prev) => (prev ? null : anchor));
  }, []);

  const storeRef = useRef(store);
  storeRef.current = store;
  const popupOpenRef = useRef(false);
  popupOpenRef.current = !!settingsAnchor || !!ctxMenu || !!editingTrackId || !!spectrogramTrackId;

  // Keyboard shortcuts (Space, Esc, ArrowLeft/Right in Now Playing view) — registered once
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = storeRef.current;
      const target = e.target as HTMLElement | null;
      const inEditable =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (e.key === "Escape" && !popupOpenRef.current && s.nowPlayingOpen) {
        s.setNowPlayingOpen(false);
        return;
      }
      if (!inEditable && s.nowPlayingOpen && e.key === "ArrowLeft") {
        e.preventDefault();
        s.stepTrack(-1);
        return;
      }
      if (!inEditable && s.nowPlayingOpen && e.key === "ArrowRight") {
        e.preventDefault();
        s.stepTrack(1);
        return;
      }
      if (!inEditable && e.code === "Space") {
        const inInteractive =
          !!target &&
          (target.tagName === "BUTTON" ||
            target.tagName === "A" ||
            !!target.closest("button, a, [role='button'], [role='tab'], [role='slider']"));
        if (!inInteractive) {
          e.preventDefault();
          s.togglePlayPause();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Tauri native drag-and-drop audio files/folders listener — registered once with disposal guard
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { getCurrentWebview } = await import("@tauri-apps/api/webview");
      const fn = await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === "over" || event.payload.type === "enter") {
          setDragOver(true);
        } else if (event.payload.type === "leave") {
          setDragOver(false);
        } else if (event.payload.type === "drop") {
          setDragOver(false);
          const paths = event.payload.paths;
          if (paths.length > 0) void storeRef.current.ingestPaths(paths, false);
        }
      });
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const hasBgImage = !!settings.bgImageUrl && settings.bgOpacity > 0;
  const isTranslucent = settings.windowOpacity < 100;
  const winAlpha = Math.max(0.6, Math.min(1, settings.windowOpacity / 100));
  const paneAlpha = hasBgImage ? Math.max(0.55, 1 - settings.bgOpacity / 100) * winAlpha : winAlpha;
  const sidebarAlpha = hasBgImage ? Math.max(0.6, 1 - settings.bgOpacity / 100) * winAlpha : Math.max(0.56, winAlpha - 0.04);
  const playerAlpha = hasBgImage ? Math.max(0.72, 1 - settings.bgOpacity / 100) * winAlpha : Math.min(1, winAlpha + 0.06);

  useEffect(() => {
    document.documentElement.toggleAttribute("data-translucent", isTranslucent);
  }, [isTranslucent]);

  return (
    <div
      className={`app-shell${hasBgImage ? " has-bg-image" : ""}${isTranslucent ? " is-translucent" : ""}`}
      style={
        hasBgImage || isTranslucent
          ? ({
              "--bg-pane-alpha": String(paneAlpha),
              "--bg-sidebar-alpha": String(sidebarAlpha),
              "--bg-player-alpha": String(playerAlpha),
            } as CSSProperties)
          : undefined
      }
    >
      {settings.bgImageUrl && settings.bgOpacity > 0 && (
        <div
          className="app-bg-layer"
          style={{
            backgroundImage: `url("${settings.bgImageUrl}")`,
            opacity: settings.bgOpacity / 100,
            filter: settings.bgBlur > 0 ? `blur(${settings.bgBlur}px)` : "none",
          }}
        />
      )}
      <div className="app-scale-root">
        <div className="app-body">
          <Sidebar
            store={store}
            onContextMenu={openContextMenu}
            onEditTrackTags={openTagEditor}
            onOpenSpectrogram={openSpectrogram}
          />

          <main className="main-panel">
            {/* Frameless custom top bar: [expand?] [playlist tabs +] ... [⚙ — □ ×] */}
            <header
              className="topbar"
              onMouseDown={(e) => {
                if (e.button === 0 && !(e.target as HTMLElement).closest("button, input, [role='tab']")) {
                  void winStartDragging();
                }
              }}
              onDoubleClick={(e) => {
                if (!(e.target as HTMLElement).closest("button, input, [role='tab']")) {
                  void winToggleMaximize();
                }
              }}
            >
              <div className="topbar-left">
                {settings.sidebarCollapsed && (
                  <button
                    type="button"
                    className="icon-btn"
                    title={t(lang, "tipExpand")}
                    onClick={() => store.setSidebarCollapsed(false)}
                  >
                    <IconSidebarToggle size={16} collapsed />
                  </button>
                )}
                <PlaylistTabs store={store} onContextMenu={openContextMenu} />
              </div>

              <WindowControls
                lang={lang}
                settingsOpen={!!settingsAnchor}
                onToggleSettings={toggleSettings}
              />
            </header>

            <PlaylistView
              store={store}
              onContextMenu={openContextMenu}
              onEditTrackTags={openTagEditor}
              onOpenSpectrogram={openSpectrogram}
            />
          </main>

          <NowPlayingView
            store={store}
            settingsOpen={!!settingsAnchor}
            onToggleSettings={toggleSettings}
            onContextMenu={openContextMenu}
          />
        </div>

        <PlayerBar store={store} />
      </div>

      {settingsAnchor && (
        <SettingsMenu
          anchor={settingsAnchor}
          store={store}
          onClose={() => setSettingsAnchor(null)}
        />
      )}

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          entries={ctxMenu.entries}
          onClose={() => setCtxMenu(null)}
        />
      )}

      {editingTrackId && store.tracks[editingTrackId] && (
        <TagEditorModal
          track={store.tracks[editingTrackId]}
          lang={lang}
          onSave={store.updateTrackTags}
          onClose={() => setEditingTrackId(null)}
        />
      )}

      {spectrogramTrackId && store.tracks[spectrogramTrackId] && (
        <SpectrogramModal
          track={store.tracks[spectrogramTrackId]}
          lang={lang}
          onClose={() => setSpectrogramTrackId(null)}
        />
      )}

      {store.toast && (
        <div
          key={store.toast.id}
          className={`app-toast ${store.toast.kind}`}
          role="status"
          aria-live="polite"
        >
          <span className="app-toast-dot" />
          <span>{store.toast.message}</span>
        </div>
      )}

      {dragOver && (
        <div className="drop-overlay">
          <span>{t(lang, "dropHint")}</span>
        </div>
      )}
    </div>
  );
}
export default App;
