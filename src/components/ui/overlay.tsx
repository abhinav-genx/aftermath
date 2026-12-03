"use client";
/** Dialog and context-menu primitives (Drive-style), no external dependencies. */
import * as React from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  width = 420,
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
}) {
  React.useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose]);
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30 p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[calc(100dvh-32px)] w-full flex-col rounded-xl border border-line bg-panel shadow-[0_24px_64px_rgba(0,0,0,0.18)]"
        style={{ maxWidth: width }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between px-6 pb-2 pt-5">
          <h2 className="text-[17px] font-semibold tracking-tight text-text">{title}</h2>
          <button onClick={onClose} className="cursor-pointer rounded-md p-1 text-faint hover:bg-raised hover:text-text" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        {/* tall content scrolls; the title and the action buttons always stay on screen */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-3">{children}</div>
        {footer && <div className="flex shrink-0 justify-end gap-2 border-t border-line px-6 pb-5 pt-4">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export interface MenuItem {
  label: string;
  icon?: React.ReactNode;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  divider?: boolean;
  shortcut?: string;
}

/** Floating menu anchored at viewport coordinates (used for right-click and ⋮ menus). */
export function Menu({ at, items, onClose }: { at: { x: number; y: number } | null; items: MenuItem[]; onClose: () => void }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [pos, setPos] = React.useState<{ x: number; y: number } | null>(null);
  React.useLayoutEffect(() => {
    if (!at || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.min(at.x, window.innerWidth - r.width - 8), y: Math.min(at.y, window.innerHeight - r.height - 8) });
  }, [at]);
  React.useEffect(() => {
    if (!at) return;
    const close = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("keydown", key);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("resize", onClose);
    };
  }, [at, onClose]);
  if (!at || typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={ref}
      role="menu"
      className="fixed z-[90] min-w-[220px] rounded-lg border border-line bg-panel py-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.14)]"
      style={{ left: (pos ?? at).x, top: (pos ?? at).y, visibility: pos ? "visible" : "hidden" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it, i) =>
        it.divider ? (
          <div key={i} className="my-1.5 h-px bg-line" />
        ) : (
          <button
            key={i}
            role="menuitem"
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onSelect?.();
            }}
            className={cn(
              "flex w-full cursor-pointer items-center gap-3 px-4 py-1.5 text-left text-[13px] disabled:cursor-default disabled:opacity-40",
              it.danger ? "text-red hover:bg-red/[0.06]" : "text-text hover:bg-raised",
            )}
          >
            <span className="flex w-4 justify-center text-muted">{it.icon}</span>
            <span className="flex-1">{it.label}</span>
            {it.shortcut && <span className="text-[11px] text-faint">{it.shortcut}</span>}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

export function TextPrompt({
  open,
  title,
  label,
  initial,
  confirmLabel,
  onClose,
  onSubmit,
  selectBase,
}: {
  open: boolean;
  title: string;
  label?: string;
  initial: string;
  confirmLabel: string;
  onClose: () => void;
  onSubmit: (v: string) => Promise<void> | void;
  /** select the name without its extension (like Drive's rename) */
  selectBase?: boolean;
}) {
  const [v, setV] = React.useState(initial);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const input = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (!open) return;
    setV(initial);
    setErr(null);
    setBusy(false);
    setTimeout(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      const dot = selectBase ? initial.lastIndexOf(".") : -1;
      el.setSelectionRange(0, dot > 0 ? dot : initial.length);
    }, 20);
  }, [open, initial, selectBase]);
  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    if (!v.trim()) return;
    setBusy(true);
    try {
      await onSubmit(v.trim());
      onClose();
    } catch (x) {
      setErr((x as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <button onClick={onClose} className="h-9 cursor-pointer rounded-md px-4 text-[13px] font-medium text-text hover:bg-raised">
            Cancel
          </button>
          <button onClick={() => submit()} disabled={busy || !v.trim()} className="h-9 cursor-pointer rounded-md bg-text px-4 text-[13px] font-medium text-white hover:bg-[#27272a] disabled:opacity-40">
            {busy ? "Saving…" : confirmLabel}
          </button>
        </>
      }
    >
      <form onSubmit={submit}>
        {label && <label className="mb-1.5 block text-[12px] text-muted">{label}</label>}
        <input
          ref={input}
          value={v}
          onChange={(e) => setV(e.target.value)}
          maxLength={160}
          className="h-10 w-full rounded-md border border-line-2 px-3 text-[14px] outline-none focus:border-text focus:ring-2 focus:ring-text/10"
        />
        {err && <p className="mt-2 text-[12px] text-red">{err}</p>}
      </form>
    </Dialog>
  );
}

export function Confirm({
  open,
  title,
  body,
  confirmLabel,
  danger,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  body: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void> | void;
}) {
  const [busy, setBusy] = React.useState(false);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <button onClick={onClose} className="h-9 cursor-pointer rounded-md px-4 text-[13px] font-medium text-text hover:bg-raised">
            Cancel
          </button>
          <button
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                setBusy(false);
                onClose();
              }
            }}
            disabled={busy}
            className={cn("h-9 cursor-pointer rounded-md px-4 text-[13px] font-medium text-white disabled:opacity-50", danger ? "bg-red hover:bg-red/90" : "bg-text hover:bg-[#27272a]")}
          >
            {busy ? "Working…" : confirmLabel}
          </button>
        </>
      }
    >
      <div className="text-[13.5px] leading-relaxed text-muted">{body}</div>
    </Dialog>
  );
}
