"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, Suspense, useContext, useEffect, useRef, useState } from "react";
import {
  Activity,
  Brain,
  ChevronDown,
  Clock,
  Cloud,
  Gauge,
  GitCompareArrows,
  HardDrive,
  LayoutDashboard,
  LogOut,
  Network,
  Play,
  Search,
  Settings,
  Star,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { NotificationBell } from "@/components/NotificationBell";
import { ChangePasswordDialog } from "@/components/ChangePasswordDialog";
import { api, useApi } from "@/lib/client";
import { cn } from "@/lib/utils";
import { DriveProvider, useDrive } from "@/components/drive/DriveProvider";
import { UploadPanel } from "@/components/drive/UploadPanel";
import { NewMenu } from "@/components/drive/NewMenu";
import { CreateReportDialog } from "@/components/drive/CreateReportDialog";
import { fmtBytes } from "@/components/drive/icons";

export interface AppStatus {
  gemini: { configured: boolean; models: { flash: string; pro: string; embedding: string } };
  workspace: { id: string; name: string; kind: string } | null;
  mode: string;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  workspaceId: string;
  role: "admin" | "member";
  mustChangePassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

const StatusCtx = createContext<{ status: AppStatus | null; reload: () => void; user: SessionUser | null }>({ status: null, reload: () => {}, user: null });
export const useAppStatus = () => useContext(StatusCtx);

const DRIVE_NAV = [
  { view: "my", label: "My Files", icon: HardDrive },
  { view: "recent", label: "Recent", icon: Clock },
  { view: "starred", label: "Starred", icon: Star },
  { view: "trash", label: "Trash", icon: Trash2 },
];

const KNOWLEDGE_NAV = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard },
  { href: "/graph", label: "Knowledge graph", icon: Network },
  { href: "/changes", label: "Changes", icon: GitCompareArrows },
  { href: "/runs", label: "Agent runs", icon: Activity },
  { href: "/memory", label: "Memory", icon: Brain },
  { href: "/optimization", label: "Optimization", icon: Gauge },
];

const AUTH_PAGES = ["/login", "/signup"];

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="0.5" y="0.5" width="23" height="23" rx="5" fill="#0a0a0a" />
      <circle cx="7" cy="12" r="2.3" fill="#fff" />
      <circle cx="17" cy="7" r="1.9" fill="#fff" />
      <circle cx="17" cy="17" r="1.9" fill="#fff" />
      <path d="M9 11.1 15.2 7.8M9 12.9l6.2 3.3" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

function UserMenu({ user }: { user: SessionUser }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  async function signOut() {
    setBusy(true);
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    window.location.href = "/login";
  }
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen(!open)} className="flex cursor-pointer items-center rounded-full p-0.5 hover:ring-4 hover:ring-raised" aria-label="Account">
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-text text-[13px] font-semibold text-white">{initials(user.name) || "U"}</span>
      </button>
      {open && (
        <div className="absolute right-0 top-12 z-50 w-72 rounded-2xl border border-line bg-panel p-2 shadow-[0_12px_32px_rgba(0,0,0,0.14)]">
          <div className="flex flex-col items-center px-3 pb-4 pt-3 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-text text-lg font-semibold text-white">{initials(user.name) || "U"}</span>
            <div className="mt-2.5 text-[15px] font-medium text-text">Hi, {user.name.split(" ")[0]}!</div>
            <div className="text-[12.5px] text-muted">{user.email}</div>
          </div>
          <div className="border-t border-line pt-1.5">
            <Link href="/settings" onClick={() => setOpen(false)} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] text-text hover:bg-raised">
              <Settings className="h-4 w-4 text-muted" /> Settings
            </Link>
            <button onClick={signOut} disabled={busy} className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] text-text hover:bg-raised">
              <LogOut className="h-4 w-4 text-muted" /> {busy ? "Signing out…" : "Sign out"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SearchBar() {
  const router = useRouter();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  useEffect(() => setQ(params.get("q") ?? ""), [params]);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (q.trim()) router.push(`/?view=search&q=${encodeURIComponent(q.trim())}`);
      }}
      className="flex h-11 w-full max-w-[720px] items-center gap-3 rounded-full bg-raised px-4 transition-colors focus-within:bg-panel focus-within:shadow-[0_1px_3px_rgba(0,0,0,0.12),0_4px_12px_rgba(0,0,0,0.06)]"
    >
      <Search className="h-[18px] w-[18px] text-muted" />
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search in AfterMath" className="h-full flex-1 bg-transparent text-[15px] text-text outline-none placeholder:text-muted" />
      {q && (
        <button type="button" onClick={() => setQ("")} className="cursor-pointer rounded-full p-1 text-muted hover:bg-line" aria-label="Clear search">
          <X className="h-4 w-4" />
        </button>
      )}
    </form>
  );
}

function SidebarNav({ path }: { path: string }) {
  const params = useSearchParams();
  const view = path === "/" ? (params.get("view") ?? "my") : null;
  const item = (active: boolean) =>
    cn(
      "flex h-8 items-center gap-3.5 rounded-full px-4 text-[13.5px] transition-colors",
      active ? "bg-text font-medium text-white" : "text-text hover:bg-raised",
    );
  return (
    <nav className="mt-4 flex-1 overflow-y-auto pr-3">
      {DRIVE_NAV.map((n) => {
        const Icon = n.icon;
        const active = view === n.view || (n.view === "my" && view === "search" && false);
        return (
          <Link key={n.view} href={n.view === "my" ? "/" : `/?view=${n.view}`} className={item(active)}>
            <Icon className="h-[18px] w-[18px]" />
            {n.label}
          </Link>
        );
      })}
      <Link href="/team" className={item(path.startsWith("/team"))}>
        <Users className="h-[18px] w-[18px]" />
        Team
      </Link>
      <div className="mb-1.5 ml-4 mt-6 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Knowledge</div>
      {KNOWLEDGE_NAV.map((n) => {
        const Icon = n.icon;
        return (
          <Link key={n.href} href={n.href} className={item(path.startsWith(n.href))}>
            <Icon className="h-[18px] w-[18px]" />
            {n.label}
          </Link>
        );
      })}
    </nav>
  );
}

function StorageMeter() {
  const { meta } = useDrive();
  if (!meta) return null;
  const pct = Math.min(100, (meta.storage.used / meta.storage.quota) * 100);
  return (
    <div className="px-4 pb-4 pt-3">
      <div className="flex items-center gap-2 text-[13px] text-text">
        <Cloud className="h-4 w-4 text-muted" /> Storage
      </div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-line">
        <div className={cn("h-full rounded-full", pct > 90 ? "bg-red" : "bg-text")} style={{ width: `${Math.max(pct, meta.storage.used ? 1 : 0)}%` }} />
      </div>
      <div className="mt-1.5 text-[12px] text-muted">
        {fmtBytes(meta.storage.used) === "—" ? "0 bytes" : fmtBytes(meta.storage.used)} of {fmtBytes(meta.storage.quota)} used
      </div>
    </div>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  if (AUTH_PAGES.includes(path)) return <>{children}</>;
  return <AppShell path={path}>{children}</AppShell>;
}

function AppShell({ path, children }: { path: string; children: React.ReactNode }) {
  const { data: status, reload } = useApi<AppStatus>("/api/status");
  const { data: me, error: meError } = useApi<{ user: SessionUser }>("/api/auth/me");
  const user = me?.user ?? null;
  useEffect(() => {
    if (meError) window.location.href = `/login?next=${encodeURIComponent(path)}`;
  }, [meError, path]);
  if (!user)
    return (
      <div className="flex min-h-screen items-center justify-center bg-panel">
        <div className="flex items-center gap-3 text-sm text-muted">
          <Logo size={20} /> Loading AfterMath…
        </div>
      </div>
    );
  return (
    <StatusCtx.Provider value={{ status, reload, user }}>
      <DriveProvider>
        <div className="flex h-screen overflow-hidden bg-panel-2">
          <aside className="sticky top-0 flex h-screen w-[256px] shrink-0 flex-col">
            <Link href="/" className="flex h-16 items-center gap-2.5 px-5">
              <Logo size={28} />
              <span className="text-[19px] font-normal tracking-tight text-text">
                AfterMath
              </span>
            </Link>
            <div className="px-3 pt-1">
              <Suspense fallback={<div className="h-12" />}>
                <NewMenu />
              </Suspense>
            </div>
            <Suspense fallback={<div className="flex-1" />}>
              <SidebarNav path={path} />
            </Suspense>
            <StorageMeter />
          </aside>
          <div className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-16 shrink-0 items-center gap-4 pr-4">
              <Suspense fallback={<div className="h-11 flex-1" />}>
                <SearchBar />
              </Suspense>
              <div className="ml-auto flex items-center gap-3">
                <span
                  className="hidden items-center gap-1.5 rounded-full border border-line bg-panel px-3 py-1.5 text-[12px] text-muted md:flex"
                  title={status?.gemini.configured ? `${status.gemini.models.flash} · ${status.gemini.models.pro}` : "Set GEMINI_API_KEY to enable AI indexing"}
                >
                  <span className={cn("h-2 w-2 rounded-full", status?.gemini.configured ? "bg-green" : "bg-amber")} />
                  {status?.gemini.configured ? "Gemini connected" : "Gemini offline"}
                </span>
                <NotificationBell />
                <UserMenu user={user} />
              </div>
            </header>
            <main className="mb-3 mr-3 min-h-0 flex-1 overflow-y-auto rounded-2xl bg-panel">
              <div className="mx-auto max-w-[1500px] px-7 py-5">{children}</div>
            </main>
          </div>
        </div>
        <UploadPanel />
        <CreateReportDialog />
        {user.mustChangePassword && <ChangePasswordDialog forced onDone={() => window.location.reload()} />}
      </DriveProvider>
    </StatusCtx.Provider>
  );
}
