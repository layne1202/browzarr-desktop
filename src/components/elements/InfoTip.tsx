"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";

interface InfoTipProps {
  content: React.ReactNode;
  className?: string;
  side?: "top" | "bottom" | "left" | "right";
  maxWidth?: number;
  iconSize?: number;
}

/**
 * Minimalist frosted-glass hover/focus InfoTip (`ⓘ`).
 * Keeps scientific UI surfaces uncluttered while keeping citations, formulas,
 * and behavioral notes one hover away.
 */
export const InfoTip: React.FC<InfoTipProps> = ({
  content,
  className = "",
  side = "top",
  maxWidth = 240,
  iconSize = 12,
}) => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const show = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      const el = triggerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const pad = 8;
      let left = r.left + r.width / 2;
      let top = r.top - pad;
      if (side === "bottom") top = r.bottom + pad;
      else if (side === "right") {
        left = r.right + pad;
        top = r.top + r.height / 2;
      } else if (side === "left") {
        left = r.left - pad;
        top = r.top + r.height / 2;
      }
      left = Math.max(maxWidth / 2 + 10, Math.min(window.innerWidth - maxWidth / 2 - 10, left));
      top = Math.max(12, Math.min(window.innerHeight - 12, top));
      setPos({ top, left });
      setOpen(true);
    }, 150);
  };

  const hide = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setOpen(false);
  };

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const transform =
    side === "bottom"
      ? "translate(-50%, 0)"
      : side === "right"
        ? "translate(0, -50%)"
        : side === "left"
          ? "translate(-100%, -50%)"
          : "translate(-50%, -100%)";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={(e) => {
          e.stopPropagation();
          if (open) hide();
          else show();
        }}
        aria-label="Info"
        className={`inline-flex items-center justify-center rounded-full text-muted-foreground/65 hover:text-foreground transition-colors cursor-help align-middle ${className}`}
      >
        <Info style={{ width: iconSize, height: iconSize }} strokeWidth={1.9} />
      </button>
      {open &&
        pos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="tooltip"
            style={{
              position: "fixed",
              top: pos.top,
              left: pos.left,
              transform,
              maxWidth,
            }}
            className="z-[260] pointer-events-none rounded-xl border border-border/70 bg-popover/90 text-popover-foreground backdrop-blur-xl px-2.5 py-1.5 text-[11px] leading-relaxed shadow-xl animate-in fade-in duration-100"
          >
            {content}
          </div>,
          document.body
        )}
    </>
  );
};
