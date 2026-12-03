"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Check, Eye, EyeOff, Loader2 } from "lucide-react";
import { Logo } from "@/components/shell/Shell";
import { api } from "@/lib/client";
import { cn } from "@/lib/utils";

/** Only allow same-origin relative paths as post-login destinations (open-redirect safe). */
export function safeNext(): string {
  if (typeof window === "undefined") return "/";
  const n = new URLSearchParams(window.location.search).get("next") ?? "/";
  return n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/api/") ? n : "/";
}

/** If a valid session already exists, skip the auth page. */
export function useRedirectIfSignedIn() {
  useEffect(() => {
    api<{ user: unknown }>("/api/auth/me")
      .then((r) => {
        if (r.user) window.location.replace(safeNext());
      })
      .catch(() => {});
  }, []);
}

export function AuthLayout({ title, subtitle, children, footer }: { title: string; subtitle: string; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <div className="grid min-h-screen bg-panel lg:grid-cols-[minmax(420px,1fr)_1.1fr]">
      <aside className="relative hidden flex-col justify-between bg-[#0a0a0a] p-10 text-white lg:flex">
        <div className="flex items-center gap-3">
          <div className="rounded-md ring-1 ring-white/20">
            <Logo size={28} />
          </div>
          <div>
            <div className="text-[15px] font-semibold tracking-tight">AfterMath</div>
            <div className="text-[11px] text-white/55">Knowledge change management</div>
          </div>
        </div>
        <div className="max-w-md">
          <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/50">Change once. Update everywhere.</div>
          <h2 className="mt-4 text-[28px] font-semibold leading-tight tracking-tight">Every piece of knowledge has a consequence.</h2>
          <p className="mt-4 text-[14px] leading-relaxed text-white/65">
            AfterMath maintains a dependency graph of your organisation&apos;s facts and documents. When a source changes, it traces the impact, prepares verified updates
            with Google Gemini, and applies them only after your approval.
          </p>
          <ul className="mt-8 space-y-3 text-[13px] text-white/80">
            {["Evidence-backed provenance for every fact", "Deterministic impact analysis and recalculation", "Human approval, atomic commits and full rollback"].map((t) => (
              <li key={t} className="flex items-center gap-2.5">
                <span className="flex h-5 w-5 items-center justify-center rounded-full border border-white/25">
                  <Check className="h-3 w-3" />
                </span>
                {t}
              </li>
            ))}
          </ul>
        </div>
        <div className="text-[11px] text-white/40">© {new Date().getFullYear()} AfterMath · Powered by Google Gemini</div>
      </aside>
      <main className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-[380px]">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <Logo size={26} />
            <span className="text-[15px] font-semibold">AfterMath</span>
          </div>
          <h1 className="text-[22px] font-semibold tracking-tight text-text">{title}</h1>
          <p className="mt-1.5 text-[13.5px] text-muted">{subtitle}</p>
          <div className="mt-8">{children}</div>
          <div className="mt-8 border-t border-line pt-5 text-center text-[13px] text-muted">{footer}</div>
        </div>
      </main>
    </div>
  );
}

export function Field({
  label,
  type = "text",
  value,
  onChange,
  autoComplete,
  error,
  hint,
  autoFocus,
}: {
  label: string;
  type?: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
  error?: string;
  hint?: string;
  autoFocus?: boolean;
}) {
  const [show, setShow] = useState(false);
  const isPw = type === "password";
  const id = label.toLowerCase().replace(/\W+/g, "-");
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[12.5px] font-medium text-text">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={isPw && !show ? "password" : isPw ? "text" : type}
          value={value}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={!!error}
          className={cn(
            "h-10 w-full rounded-md border bg-panel px-3 text-[14px] text-text outline-none transition-shadow placeholder:text-faint focus:ring-2",
            error ? "border-red focus:ring-red/15" : "border-line-2 focus:border-text focus:ring-text/10",
            isPw && "pr-10",
          )}
        />
        {isPw && (
          <button type="button" onClick={() => setShow(!show)} className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer text-faint hover:text-text" aria-label={show ? "Hide password" : "Show password"}>
            {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        )}
      </div>
      {error ? <p className="mt-1.5 text-[12px] text-red">{error}</p> : hint ? <p className="mt-1.5 text-[12px] text-faint">{hint}</p> : null}
    </div>
  );
}

export function SubmitButton({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <button
      type="submit"
      disabled={busy}
      className="flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-md bg-text text-[14px] font-medium text-white transition-colors hover:bg-[#27272a] disabled:opacity-60"
    >
      {busy && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
}

export function FormError({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return <div className="rounded-md border border-red/25 bg-red/[0.05] px-3 py-2.5 text-[13px] text-red">{children}</div>;
}

export { Link };
