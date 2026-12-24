import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { isTauri, winStartDragging } from "./lib/tauri";
import { t } from "./theme/i18n";
import { IconSidebarToggle } from "./theme/icons";
import type { ContextMenuEntry } from "./types/player";
import { useZeotropeStore } from "./state/useStore";
import { ContextMenu } from "./components/ContextMenu";
import { PlayerBar } from "./components/PlayerBar";
import { PlaylistTabs } from "./components/PlaylistTabs";
import { PlaylistView } from "./components/PlaylistView";
import { SettingsMenu } from "./components/SettingsMenu";
import { Sidebar } from "./components/Sidebar";
import { WindowControls } from "./components/WindowControls";
import { ZoetropeView } from "./components/ZoetropeView";

interface MenuPopup {
  x: number;
  y: number;
  entries: ContextMenuEntry[];
}

export function App() {
  const store = useZeotropeStore();
  const { settings } = store;
  const lang = settings.lang;

  const [settingsAnchor, setSettingsAnchor] = useState<DOMRect | null>(null);
  const [ctxMenu, setCtxMenu] = useState<MenuPopup | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const openContextMenu = useCallback((x: number, y: number, entries: ContextMenuEntry[]) => {
    setSettingsAnchor(null);
    setCtxMenu({ x, y, entries });
  }, []);

  const toggleSettings = useCallback((anchor: DOMRect) => {
    setCtxMenu(null);
    setSettingsAnchor((prev) => (prev ? null : anchor));
  }, []);

  // Keyboard shortcuts (Space, Esc)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");
      if (e.key === "Escape" && store.zoetropeOpen) {
        store.setZoetropeOpen(false);
        return;
      }
      if (!inInput && store.zoetropeOpen && e.key === "ArrowLeft") {
        e.preventDefault();
        store.stepTrack(-1);
        return;
      }
      if (!inInput && store.zoetropeOpen && e.key === "ArrowRight") {
        e.preventDefault();
        store.stepTrack(1);
        return;
      }
      if (!inInput && e.code === "Space") {
        e.preventDefault();
        store.togglePlayPause();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store]);

  // Tauri native drag-and-drop audio files/folders listener
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { getCurrentWebview } = await import("@tauri-apps/api/webview");
      unlisten = await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === "over" || event.payload.type === "enter") {
          setDragOver(true);
        } else if (event.payload.type === "leave") {
          setDragOver(false);
        } else if (event.payload.type === "drop") {
          setDragOver(false);
          const paths = event.payload.paths;
          if (paths.length > 0) void store.ingestPaths(paths, false);
        }
      });
    })();
    return () => unlisten?.();
  }, [store]);

  const hasBgImage = !!settings.bgImageUrl && settings.bgOpacity > 0;
  const paneAlpha = hasBgImage ? Math.max(0.55, 1 - settings.bgOpacity / 100) : 1;
  const sidebarAlpha = hasBgImage ? Math.max(0.60, paneAlpha) : 1;
  const playerAlpha = hasBgImage ? Math.max(0.72, paneAlpha) : 1;

  return (
    <div
      className={`app-shell${hasBgImage ? " has-bg-image" : ""}`}
      style={
        hasBgImage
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
          <Sidebar store={store} onContextMenu={openContextMenu} />

          <main className="main-panel">
            {/* Frameless custom top bar: [expand?] [playlist tabs +] ... [⚙ — □ ×] */}
            <header
              className="topbar"
              onMouseDown={(e) => {
                if (e.button === 0 && !(e.target as HTMLElement).closest("button, input, [role='tab']")) {
                  void winStartDragging();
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

            <PlaylistView store={store} onContextMenu={openContextMenu} />
          </main>

          <ZoetropeView
            store={store}
            settingsOpen={!!settingsAnchor}
            onToggleSettings={toggleSettings}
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

      {dragOver && (
        <div className="drop-overlay">
          <span>{t(lang, "dropHint")}</span>
        </div>
      )}
    </div>
  );
}
export default App;
