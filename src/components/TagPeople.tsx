"use client";
/** People tagged on a file (admins can add/remove). Tagged people are notified when the file changes. */
import { useEffect, useRef, useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { api } from "@/lib/client";
import { cn } from "@/lib/utils";
import { useAppStatus } from "@/components/shell/Shell";

interface Tag {
  user_id: string;
  name: string;
  email: string;
}
interface Member {
  id: string;
  name: string;
  email: string;
  role: string;
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

export function TagPeople({ documentId, compact }: { documentId: string; compact?: boolean }) {
  const { user } = useAppStatus();
  const isAdmin = user?.role === "admin";
  const [tags, setTags] = useState<Tag[]>([]);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const load = () =>
    api<{ tags: Tag[] }>(`/api/drive/files/${documentId}/tags`)
      .then((r) => setTags(r.tags))
      .catch(() => {});
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId]);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  async function toggle(m: Member) {
    setErr(null);
    try {
      if (tags.some((t) => t.user_id === m.id)) await api(`/api/drive/files/${documentId}/tags?userId=${m.id}`, { method: "DELETE" });
      else await api(`/api/drive/files/${documentId}/tags`, { body: { userId: m.id } });
      await load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="relative" ref={ref}>
      <div className="flex flex-wrap items-center gap-1.5">
        {tags.map((t) => (
          <span key={t.user_id} className="flex items-center gap-1.5 rounded-full border border-line-2 bg-panel py-0.5 pl-0.5 pr-2.5 text-[12px] text-text" title={t.email}>
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-text text-[9px] font-semibold text-white">{initials(t.name)}</span>
            {t.user_id === user?.id ? "You" : t.name}
          </span>
        ))}
        {!tags.length && <span className="text-[12px] text-muted">{compact ? "No one tagged" : "No one is tagged on this file."}</span>}
        {isAdmin && (
          <button
            onClick={() => {
              setOpen(!open);
              if (!members) api<{ members: Member[] }>("/api/team").then((r) => setMembers(r.members));
            }}
            className="flex h-6 cursor-pointer items-center gap-1 rounded-full border border-dashed border-line-2 px-2.5 text-[12px] text-text hover:bg-raised"
          >
            <Plus className="h-3 w-3" /> Tag people
          </button>
        )}
      </div>
      {open && (
        <div className="absolute left-0 top-8 z-40 w-72 rounded-xl border border-line bg-panel p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.14)]">
          <div className="flex items-center justify-between px-2 py-1.5">
            <span className="text-[12px] font-medium text-text">Notify these people about changes</span>
            <button onClick={() => setOpen(false)} className="cursor-pointer rounded p-0.5 text-muted hover:bg-raised" aria-label="Close">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {!members && <div className="px-2 py-3 text-[12px] text-muted">Loading…</div>}
          {members?.map((m) => {
            const on = tags.some((t) => t.user_id === m.id);
            return (
              <button key={m.id} onClick={() => toggle(m)} className={cn("flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-raised")}>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-text text-[10.5px] font-semibold text-white">{initials(m.name)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-text">
                    {m.name}
                    {m.id === user?.id ? " (you)" : ""}
                  </span>
                  <span className="block truncate text-[11px] text-muted">{m.email}</span>
                </span>
                <span className={cn("flex h-4 w-4 items-center justify-center rounded border", on ? "border-text bg-text text-white" : "border-line-2")}>{on && <Check className="h-3 w-3" />}</span>
              </button>
            );
          })}
          {err && <div className="px-2 py-1 text-[11.5px] text-red">{err}</div>}
        </div>
      )}
    </div>
  );
}
