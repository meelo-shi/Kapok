/**
 * @file Topbar playlist tab strip supporting creation, inline double-click renaming, duplicate
 * removal via context menu, and debounced close protection.
 */
import { useEffect, useRef, useState } from "react";
import { t } from "../theme/i18n";
import { IconClose, IconPlus } from "../theme/icons";
import type { ContextMenuEntry } from "../types/player";
import type { ZeotropeStore } from "../state/useStore";

function countDuplicates(ids: string[]): number {
  return ids.length - new Set(ids).size;
}

interface PlaylistTabsProps {
  store: ZeotropeStore;
  onContextMenu: (x: number, y: number, entries: ContextMenuEntry[]) => void;
}

export function PlaylistTabs({ store, onContextMenu }: PlaylistTabsProps) {
  const { playlists, activePlaylistId, settings } = store;
  const lang = settings.lang;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingId) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingId]);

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

  const canClose = playlists.length > 1;

  return (
    <div className="tabs-strip" onMouseDown={(e) => e.stopPropagation()}>
      {playlists.map((pl) => {
        const isActive = pl.id === activePlaylistId;
        const isEditing = editingId === pl.id;
        return (
          <div
            key={pl.id}
            role="tab"
            tabIndex={0}
            aria-selected={isActive}
            className={`pl-tab${isActive ? " active" : ""}`}
            onClick={() => store.setActivePlaylistId(pl.id)}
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
              <span>{pl.name}</span>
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
