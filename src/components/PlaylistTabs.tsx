/**
 * @file Topbar playlist tab strip supporting creation, inline double-click renaming, horizontal
 * drag-to-reorder, duplicate removal / clear via context menu, and debounced close protection.
 */
import { useEffect, useRef, useState } from "react";
import { t } from "../theme/i18n";
import { IconClose, IconPlus, IconTrash } from "../theme/icons";
import type { ContextMenuEntry } from "../types/player";
import type { PlayerStore } from "../state/useStore";

function countDuplicates(ids: string[]): number {
  return ids.length - new Set(ids).size;
}

interface PlaylistTabsProps {
  store: PlayerStore;
  onContextMenu: (x: number, y: number, entries: ContextMenuEntry[]) => void;
}

interface TabDragState {
  fromIdx: number;
  insertIdx: number;
  indicatorLeft: number;
}

export function PlaylistTabs({ store, onContextMenu }: PlaylistTabsProps) {
  const { playlists, activePlaylistId, settings } = store;
  const lang = settings.lang;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [tabDrag, setTabDrag] = useState<TabDragState | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLDivElement | null)[]>([]);
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  tabRefs.current.length = playlists.length;

  useEffect(() => {
    if (editingId) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingId]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const beginRename = (id: string, currentName: string) => {
    setEditingId(id);
    setDraftName(currentName);
  };

  const commitRename = () => {
    if (editingId) {
      store.renamePlaylist(editingId, draftName);
      setEditingId(null);
    }
  };

  const computeTabInsert = (clientX: number) => {
    const strip = stripRef.current;
    const len = playlists.length;
    if (!strip || len === 0) return { insertIdx: 0, indicatorLeft: 0 };
    const stripRect = strip.getBoundingClientRect();
    const scale = settings.uiScale || 1;
    let insertIdx = len;
    let edgeX = stripRect.left;

    for (let i = 0; i < len; i += 1) {
      const el = tabRefs.current[i];
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (clientX < r.left + r.width / 2) {
        insertIdx = i;
        edgeX = r.left - 2;
        return {
          insertIdx,
          indicatorLeft: (edgeX - stripRect.left) / scale + strip.scrollLeft,
        };
      }
      edgeX = r.right + 2;
    }

    return {
      insertIdx,
      indicatorLeft: (edgeX - stripRect.left) / scale + strip.scrollLeft,
    };
  };

  const handleTabPointerDown = (e: React.PointerEvent<HTMLDivElement>, idx: number, isEditing: boolean) => {
    if (e.button !== 0 || isEditing || playlists.length <= 1) return;
    if ((e.target as HTMLElement).closest("button, input")) return;

    dragCleanupRef.current?.();
    const startX = e.clientX;
    let active = false;

    const onMove = (ev: PointerEvent) => {
      if (!active && Math.abs(ev.clientX - startX) >= 6) {
        active = true;
        suppressClickRef.current = true;
      }
      if (!active) return;
      const pos = computeTabInsert(ev.clientX);
      setTabDrag({ fromIdx: idx, insertIdx: pos.insertIdx, indicatorLeft: pos.indicatorLeft });
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      dragCleanupRef.current = null;
    };

    const resetSuppressClick = () => {
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    };

    const onUp = (ev: PointerEvent) => {
      cleanup();
      if (active) {
        resetSuppressClick();
        const { insertIdx } = computeTabInsert(ev.clientX);
        store.reorderPlaylists(idx, insertIdx);
      }
      setTabDrag(null);
    };

    const onCancel = () => {
      cleanup();
      if (active) resetSuppressClick();
      setTabDrag(null);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const canClose = playlists.length > 1;

  return (
    <div ref={stripRef} className="tabs-strip" onMouseDown={(e) => e.stopPropagation()}>
      {playlists.map((pl, idx) => {
        const isActive = pl.id === activePlaylistId;
        const isEditing = editingId === pl.id;
        return (
          <div
            key={pl.id}
            data-playlist-id={pl.id}
            ref={(el) => {
              tabRefs.current[idx] = el;
            }}
            role="tab"
            tabIndex={0}
            aria-selected={isActive}
            className={`pl-tab${isActive ? " active" : ""}${
              tabDrag?.fromIdx === idx ? " dragging-source" : ""
            }`}
            onPointerDown={(e) => handleTabPointerDown(e, idx, isEditing)}
            onClick={() => {
              if (suppressClickRef.current) {
                suppressClickRef.current = false;
                return;
              }
              store.setActivePlaylistId(pl.id);
            }}
            onKeyDown={(e) => {
              if (!isEditing && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                store.setActivePlaylistId(pl.id);
              }
            }}
            onDoubleClick={() => beginRename(pl.id, pl.name)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const dupCount = countDuplicates(pl.trackIds);
              onContextMenu(e.clientX, e.clientY, [
                {
                  id: "rename",
                  label: t(lang, "plRename"),
                  onClick: () => beginRename(pl.id, pl.name),
                },
                {
                  id: "dedupe",
                  label: dupCount > 0 ? `${t(lang, "plDedupe")} (${dupCount})` : t(lang, "plDedupe"),
                  disabled: dupCount === 0,
                  separatorBefore: true,
                  onClick: () => store.dedupePlaylist(pl.id),
                },
                {
                  id: "clear",
                  label: t(lang, "plClear"),
                  danger: true,
                  disabled: pl.trackIds.length === 0,
                  separatorBefore: true,
                  icon: <IconTrash size={14} />,
                  onClick: () => store.clearPlaylist(pl.id),
                },
              ]);
            }}
          >
            {isEditing ? (
              <input
                ref={inputRef}
                className="pl-tab-input"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename();
                  if (e.key === "Escape") setEditingId(null);
                }}
              />
            ) : (
              <span className="pl-tab-name">{pl.name}</span>
            )}
            {canClose && !isEditing && (
              <button
                type="button"
                className="pl-tab-close"
                aria-label={t(lang, "plDelete")}
                onClick={(e) => {
                  e.stopPropagation();
                  store.deletePlaylist(pl.id);
                }}
              >
                <IconClose size={9} />
              </button>
            )}
          </div>
        );
      })}
      {tabDrag && (
        <div className="tab-drag-indicator" style={{ left: tabDrag.indicatorLeft }} />
      )}
      <button
        type="button"
        className="icon-btn"
        style={{ width: 26, height: 26, flexShrink: 0 }}
        title={t(lang, "menuNewPlaylist")}
        onClick={store.createPlaylist}
      >
        <IconPlus size={14} />
      </button>
    </div>
  );
}
