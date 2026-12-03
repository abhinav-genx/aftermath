"use client";
/** Bell icon with unread badge; notifications are only marked read by an explicit action. */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Bell, Check, CheckCheck, FilePen, GitPullRequestArrow, ImageIcon, RefreshCw, Tag, Upload } from "lucide-react";
import { api } from "@/lib/client";
import { cn, timeAgo } from "@/lib/utils";

interface Note {
  id: string;
  type: string;
  title: string;
  body: string | null;
  document_id: string | null;
  run_id: string | null;
  actor: string | null;
  created_at: string;
  read_at: string | null;
  document_title: string | null;
  trashed_at: string | null;
}

const ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  tagged: Tag,
  edited: FilePen,
  new_version: Upload,
  update_proposed: GitPullRequestArrow,
  updated: RefreshCw,
  outdated: AlertTriangle,
  image_regenerated: ImageIcon,
};

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"unread" | "all">("unread");
  const [items, setItems] = useState<Note[]>([]);
  const [unread, setUnread] = useState(0);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ notifications: Note[]; unread: number }>(`/api/notifications${tab === "unread" ? "?unread=1" : ""}`);
      setItems(r.notifications);
      setUnread(r.unread);
    } catch {}
  }, [tab]);

  useEffect(() => {
    void load();
    const t = setInterval(load, open ? 5000 : 20000);
    return () => clearInterval(t);
  }, [load, open]);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  async function mark(ids: string[] | "all", read = true) {
    await api("/api/notifications", { body: { ids, read } }).catch(() => {});
    void load();
  }

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen(!open)}
        className={cn("relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-full hover:bg-raised", open && "bg-raised")}
        aria-label={`Notifications${unread ? ` (${unread} unread)` : ""}`}
      >
        <Bell className="h-[20px] w-[20px] text-text" />
        {unread > 0 && (
          <span className="absolute right-1 top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red px-1 text-[10.5px] font-semibold text-white ring-2 ring-panel-2">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-12 z-50 w-[420px] overflow-hidden rounded-2xl border border-line bg-panel shadow-[0_16px_40px_rgba(0,0,0,0.16)]">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <div className="text-[15px] font-semibold text-text">Notifications</div>
            <button onClick={() => mark("all")} disabled={!unread} className="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-text hover:bg-raised disabled:opacity-40">
              <CheckCheck className="h-3.5 w-3.5" /> Mark all as read
            </button>
          </div>
          <div className="flex gap-1 border-b border-line px-3 py-2">
            {(["unread", "all"] as const).map((t) => (
              <button key={t} onClick={() => setTab(t)} className={cn("h-7 cursor-pointer rounded-full px-3 text-[12px]", tab === t ? "bg-text text-white" : "text-text hover:bg-raised")}>
                {t === "unread" ? `Unread${unread ? ` (${unread})` : ""}` : "All"}
              </button>
            ))}
          </div>
          <div className="max-h-[460px] overflow-y-auto">
            {!items.length && (
              <div className="flex flex-col items-center px-6 py-12 text-center">
                <Bell className="h-8 w-8 text-faint" />
                <div className="mt-3 text-[13.5px] text-text">{tab === "unread" ? "You're all caught up" : "No notifications yet"}</div>
                <div className="mt-1 text-[12px] text-muted">You&apos;ll be notified about changes to files you&apos;re tagged on.</div>
              </div>
            )}
            {items.map((n) => {
              const Icon = ICON[n.type] ?? Bell;
              const isUnread = !n.read_at;
              return (
                <div key={n.id} className={cn("flex gap-3 border-b border-line px-4 py-3", isUnread && "bg-panel-2")}>
                  <div className={cn("mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full", n.type === "outdated" ? "bg-amber/10 text-amber" : "bg-raised text-text")}>
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className={cn("text-[13px] leading-snug text-text", isUnread && "font-semibold")}>{n.title}</div>
                    {n.body && <div className="mt-0.5 text-[12px] leading-snug text-muted">{n.body}</div>}
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]">
                      <span className="text-faint">{timeAgo(n.created_at)}</span>
                      {n.document_id && !n.trashed_at && (
                        <Link href={`/documents/${n.document_id}`} onClick={() => setOpen(false)} className="font-medium text-text hover:underline">
                          Open file
                        </Link>
                      )}
                      {n.run_id && (
                        <Link href={`/runs/${n.run_id}`} onClick={() => setOpen(false)} className="font-medium text-text hover:underline">
                          {n.type === "update_proposed" ? "Review update" : "View changes"}
                        </Link>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={() => mark([n.id], isUnread)}
                    title={isUnread ? "Mark as read" : "Mark as unread"}
                    className={cn("mt-0.5 flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] font-medium", isUnread ? "border-text text-text hover:bg-text hover:text-white" : "border-line text-faint hover:text-text")}
                  >
                    <Check className="h-3 w-3" /> {isUnread ? "Read" : "Unread"}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
