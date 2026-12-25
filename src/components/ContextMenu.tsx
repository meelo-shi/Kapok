/**
 * @file Viewport-clamped floating context menu with backdrop dismissal and Escape handling.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ContextMenuEntry } from "../types/player";

interface ContextMenuProps {
  x: number;
  y: number;
  entries: ContextMenuEntry[];
  onClose: () => void;
}

export function ContextMenu({ x, y, entries, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const left = Math.min(x, window.innerWidth - rect.width - 10);
    const top = Math.min(y, window.innerHeight - rect.height - 10);
    setPos({ left: Math.max(8, left), top: Math.max(8, top) });
  }, [x, y, entries.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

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
        ref={ref}
        className="floating-menu"
        style={{ left: pos.left, top: pos.top }}
        onMouseDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        {entries.map((entry) => (
          <div key={entry.id}>
            {entry.separatorBefore && <div className="menu-sep" />}
            <button
              type="button"
              disabled={entry.disabled}
              className={`menu-item${entry.danger ? " danger" : ""}`}
              onClick={() => {
                if (entry.disabled) return;
                onClose();
                entry.onClick();
              }}
            >
              {entry.icon && <span style={{ display: "grid", placeItems: "center", width: 16 }}>{entry.icon}</span>}
              <span className="menu-item-label">{entry.label}</span>
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
