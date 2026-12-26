/**
 * @file Viewport-clamped floating context menu with cascading submenu support,
 * keyboard navigation, backdrop dismissal, and Escape handling.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconChevronRight } from "../theme/icons";
import type { ContextMenuEntry } from "../types/player";

interface ContextMenuProps {
  x: number;
  y: number;
  entries: ContextMenuEntry[];
  onClose: () => void;
}

export function ContextMenu({ x, y, entries, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const closeSubTimer = useRef<number | null>(null);

  const [pos, setPos] = useState({ left: x, top: y });
  const [openSub, setOpenSub] = useState<{ entry: ContextMenuEntry; anchor: DOMRect } | null>(null);
  const [subPos, setSubPos] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const left = Math.min(x, window.innerWidth - rect.width - 10);
    const top = Math.min(y, window.innerHeight - rect.height - 10);
    setPos({ left: Math.max(8, left), top: Math.max(8, top) });
  }, [x, y, entries.length]);

  useLayoutEffect(() => {
    if (!openSub || !subRef.current || !ref.current) return;
    const mRect = ref.current.getBoundingClientRect();
    const sRect = subRef.current.getBoundingClientRect();
    const gap = 4;
    let left = mRect.right + gap;
    if (left + sRect.width > window.innerWidth - 8) {
      left = Math.max(8, mRect.left - sRect.width - gap);
    }
    const top = Math.max(8, Math.min(openSub.anchor.top - 6, window.innerHeight - sRect.height - 8));
    setSubPos({ left, top });
  }, [openSub]);

  useEffect(() => {
    setOpenSub(null);
  }, [x, y, entries]);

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
        {entries.map((entry) => {
          const hasSub = !!(entry.children && entry.children.length > 0);
          return (
            <div key={entry.id}>
              {entry.separatorBefore && <div className="menu-sep" />}
              <button
                type="button"
                disabled={entry.disabled}
                className={`menu-item${entry.danger ? " danger" : ""}`}
                aria-haspopup={hasSub ? "menu" : undefined}
                aria-expanded={hasSub ? openSub?.entry.id === entry.id : undefined}
                onMouseEnter={(e) => {
                  if (hasSub && !entry.disabled) {
                    cancelSubClose();
                    setOpenSub({ entry, anchor: e.currentTarget.getBoundingClientRect() });
                  } else {
                    scheduleSubClose();
                  }
                }}
                onMouseLeave={hasSub ? scheduleSubClose : undefined}
                onClick={(e) => {
                  if (entry.disabled) return;
                  if (hasSub) {
                    cancelSubClose();
                    setOpenSub((prev) =>
                      prev?.entry.id === entry.id
                        ? null
                        : { entry, anchor: e.currentTarget.getBoundingClientRect() },
                    );
                    return;
                  }
                  onClose();
                  entry.onClick?.();
                }}
                onKeyDown={(e) => {
                  if (!hasSub || entry.disabled) return;
                  if (e.key === "ArrowRight") {
                    e.preventDefault();
                    cancelSubClose();
                    setOpenSub({ entry, anchor: e.currentTarget.getBoundingClientRect() });
                  } else if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    setOpenSub(null);
                  }
                }}
              >
                {entry.icon && (
                  <span style={{ display: "grid", placeItems: "center", width: 16 }}>{entry.icon}</span>
                )}
                <span className="menu-item-label">{entry.label}</span>
                {hasSub && (
                  <span className="menu-item-badge">
                    <IconChevronRight size={12} />
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>

      {openSub && openSub.entry.children && (
        <div
          ref={subRef}
          className="floating-menu"
          style={{ left: subPos.left, top: subPos.top, minWidth: 168 }}
          onMouseEnter={cancelSubClose}
          onMouseLeave={scheduleSubClose}
          onMouseDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          {openSub.entry.children.map((sub) => (
            <div key={sub.id}>
              {sub.separatorBefore && <div className="menu-sep" />}
              <button
                type="button"
                disabled={sub.disabled}
                className={`menu-item${sub.danger ? " danger" : ""}`}
                onClick={() => {
                  if (sub.disabled) return;
                  onClose();
                  sub.onClick?.();
                }}
              >
                {sub.icon && (
                  <span style={{ display: "grid", placeItems: "center", width: 16 }}>{sub.icon}</span>
                )}
                <span className="menu-item-label">{sub.label}</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
