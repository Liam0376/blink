"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import NextImage from "next/image";
import { X } from "lucide-react";

/** Full-screen receipt viewer. Rendered in a portal so making the app shell
 *  inert cannot affect the dialog itself. Same focus/escape contract as QuickAdd. */
export default function ReceiptViewer({
  src,
  label,
  onClose,
}: {
  src: string;
  label: string;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const backgroundEls = Array.from(document.querySelectorAll<HTMLElement>("aside, header, main, nav"));
    const backgroundState = backgroundEls.map((el) => ({
      el,
      inert: el.inert,
      ariaHidden: el.getAttribute("aria-hidden"),
    }));
    for (const { el } of backgroundState) {
      el.inert = true;
      el.setAttribute("aria-hidden", "true");
    }
    document.body.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const root = panelRef.current;
      if (!root) return;
      const items = Array.from(
        root.querySelectorAll<HTMLElement>("button, [tabindex]:not([tabindex='-1'])")
      ).filter((el) => !el.hasAttribute("disabled") && el.getClientRects().length > 0);
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey);
      for (const { el, inert, ariaHidden } of backgroundState) {
        el.inert = inert;
        if (ariaHidden === null) el.removeAttribute("aria-hidden");
        else el.setAttribute("aria-hidden", ariaHidden);
      }
      if (previouslyFocused?.isConnected) previouslyFocused.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`Receipt for ${label}`}
    >
      <div className="absolute inset-0 animate-fade-in" style={{ background: "var(--scrim)" }} onClick={onClose} aria-hidden />
      <div
        ref={panelRef}
        className="relative w-full max-w-3xl max-h-[92dvh] flex flex-col rounded-[24px] overflow-hidden animate-sheet-in"
        style={{ background: "var(--sheen)", boxShadow: "var(--float-shadow)" }}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3" style={{ borderBottom: "1px solid var(--line-strong)" }}>
          <div className="min-w-0">
            <p className="text-sm font-semibold">Receipt</p>
            <p className="text-xs truncate" style={{ color: "var(--muted)" }}>{label}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close receipt"
            className="w-11 h-11 -m-1 rounded-xl flex items-center justify-center shrink-0"
            style={{ color: "var(--muted)" }}
          >
            <X size={20} />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-auto p-4 flex items-center justify-center" style={{ background: "var(--surface)" }}>
          <NextImage
            src={src}
            alt={`Receipt for ${label}`}
            width={1000}
            height={1000}
            unoptimized
            className="max-h-[70dvh] w-auto h-auto max-w-full object-contain rounded-xl"
          />
        </div>
      </div>
    </div>,
    document.body
  );
}
