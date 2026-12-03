"use client";
/** AfterMath images (Phase 3): composed PNG preview, background status, live link and downloads. */
import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Download, Globe, ImageIcon, Link2Off, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { api } from "@/lib/client";
import { cn } from "@/lib/utils";
import { Confirm } from "@/components/ui/overlay";

interface ImageStatus {
  kind: "ai" | "chart";
  aspect: string;
  background: "ready" | "generating" | "failed" | "none";
  error?: string | null;
  model?: string | null;
  prompt?: string;
  version: number;
  embedUrl: string | null;
}

const RATIO: Record<string, string> = { "16:9": "16 / 9", "1:1": "1 / 1", "4:5": "4 / 5", "9:16": "9 / 16" };

/** Status of an image; polls while Gemini is still painting the background. */
export function useImage(documentId: string, version: number) {
  const [st, setSt] = useState<ImageStatus | null>(null);
  const load = useCallback(
    () =>
      api<ImageStatus>(`/api/drive/files/${documentId}/image?format=json`)
        .then(setSt)
        .catch(() => {}),
    [documentId],
  );
  useEffect(() => {
    void load();
  }, [load, version]);
  useEffect(() => {
    if (st?.background !== "generating") return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [st?.background, load]);
  const src = st ? `/api/drive/files/${documentId}/image?format=png&v=${st.version}-${st.background}` : null;
  return { st, src, reload: load };
}

export function ImageThumb({ id, version }: { id: string; version: number }) {
  const { st, src } = useImage(id, version);
  return (
    <div className="flex h-full items-center justify-center">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="max-h-full max-w-full rounded border border-line object-contain" />
      ) : (
        <ImageIcon className="h-8 w-8 text-faint" />
      )}
      {st?.background === "generating" && (
        <span className="absolute bottom-2 right-2 flex items-center gap-1 rounded-full bg-text px-2 py-0.5 text-[10.5px] text-white">
          <Loader2 className="h-3 w-3 animate-spin" /> Painting
        </span>
      )}
    </div>
  );
}

export function ImageViewer({ documentId, version, isAdmin }: { documentId: string; version: number; isAdmin: boolean }) {
  const { st, src, reload } = useImage(documentId, version);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const absolute = st?.embedUrl && typeof window !== "undefined" ? `${window.location.origin}${st.embedUrl}` : null;

  async function setEmbed(enabled: boolean) {
    setErr(null);
    setBusy(true);
    try {
      await api(`/api/drive/files/${documentId}/embed`, { body: { enabled } });
      await reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="flex items-center justify-center rounded-xl border border-line bg-panel-2 p-4">
        <div className="relative w-full" style={{ maxWidth: st?.aspect === "9:16" ? 380 : st?.aspect === "4:5" ? 520 : st?.aspect === "1:1" ? 600 : 960, aspectRatio: RATIO[st?.aspect ?? "16:9"] }}>
          {src ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={src} alt="Image preview" className="h-full w-full rounded-lg object-contain shadow-[0_8px_24px_rgba(0,0,0,0.12)]" />
          ) : (
            <div className="flex h-full items-center justify-center text-[13px] text-muted">Loading…</div>
          )}
          {st?.background === "generating" && (
            <span className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-black/70 px-3 py-1 text-[12px] text-white">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Gemini is painting the image…
            </span>
          )}
        </div>
      </div>
      <div className="space-y-4">
        <div className="rounded-xl border border-line p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">How this image stays in sync</div>
          {st?.kind === "chart" ? (
            <p className="mt-2 text-[12.5px] leading-relaxed text-muted">Drawn from linked numbers. When a source value changes the chart is redrawn exactly — no AI call, no new picture.</p>
          ) : (
            <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
              The headline, price and footer are a live text layer linked to your files, so they update instantly. The picture underneath is painted by Gemini and only
              re-generated when an approved change alters its concept.
            </p>
          )}
          {st?.kind === "ai" && (
            <div className="mt-3 flex items-center justify-between gap-2 text-[12px]">
              <span className={cn("flex items-center gap-1.5", st.background === "failed" ? "text-red" : "text-text")}>
                {st.background === "ready" && <Sparkles className="h-3.5 w-3.5" />}
                {st.background === "ready" ? `Painted by ${st.model ?? "Gemini"}` : st.background === "failed" ? "Picture failed" : "Painting…"}
              </span>
              <button
                onClick={() => setConfirmRegen(true)}
                disabled={st.background === "generating"}
                className="flex cursor-pointer items-center gap-1 rounded-full border border-line-2 px-2.5 py-1 text-[11.5px] font-medium text-text hover:bg-raised disabled:opacity-40"
              >
                <RefreshCw className="h-3 w-3" /> {st.background === "failed" ? "Try again" : "New picture"}
              </button>
            </div>
          )}
          {st?.background === "failed" && st.error && <p className="mt-2 text-[11.5px] text-red">{st.error}</p>}
        </div>

        <div className="rounded-xl border border-line p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Download</div>
          <div className="mt-2 flex gap-2">
            <a href={`/api/drive/files/${documentId}/download`} className="flex h-8 items-center gap-1.5 rounded-full bg-text px-3 text-[12.5px] font-medium text-white hover:bg-[#27272a]">
              <Download className="h-3.5 w-3.5" /> PNG
            </a>
            <a href={`/api/drive/files/${documentId}/download?format=svg`} className="flex h-8 items-center gap-1.5 rounded-full border border-line-2 px-3 text-[12.5px] font-medium text-text hover:bg-raised">
              <Download className="h-3.5 w-3.5" /> SVG
            </a>
          </div>
        </div>

        <div className="rounded-xl border border-line p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">
            <Globe className="h-3.5 w-3.5" /> Live link
          </div>
          <p className="mt-2 text-[12px] leading-relaxed text-muted">
            Use the image on a website or in an email: the link always serves the current version, so it updates when your files change. Anyone with the link can view it.
          </p>
          {absolute ? (
            <>
              <div className="mono mt-2 truncate rounded bg-panel-2 px-2 py-1.5 text-[11px] text-text">{absolute}</div>
              <div className="mt-2 flex gap-2">
                <button
                  onClick={() => {
                    void navigator.clipboard.writeText(absolute);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                  className="flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-text px-3 text-[12.5px] font-medium text-white hover:bg-[#27272a]"
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? "Copied" : "Copy link"}
                </button>
                {isAdmin && (
                  <button onClick={() => setEmbed(false)} disabled={busy} className="flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium text-red hover:bg-red/[0.06] disabled:opacity-40">
                    <Link2Off className="h-3.5 w-3.5" /> Revoke
                  </button>
                )}
              </div>
            </>
          ) : isAdmin ? (
            <button onClick={() => setEmbed(true)} disabled={busy} className="mt-2 flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-line-2 px-3 text-[12.5px] font-medium text-text hover:bg-raised disabled:opacity-40">
              <Globe className="h-3.5 w-3.5" /> Publish live link
            </button>
          ) : (
            <p className="mt-2 text-[12px] text-faint">Not published. Ask an admin to publish a live link.</p>
          )}
          {err && <p className="mt-2 text-[11.5px] text-red">{err}</p>}
        </div>
      </div>
      <Confirm
        open={confirmRegen}
        title="Paint a new picture?"
        body={<>Gemini will generate a new picture from the current visual prompt (one image-model call). The text layer stays the same. People tagged on this file are notified.</>}
        confirmLabel="Generate"
        onClose={() => setConfirmRegen(false)}
        onConfirm={async () => {
          try {
            await api(`/api/drive/files/${documentId}/image`, { body: { action: "regenerate" } });
            await reload();
          } catch (e) {
            setErr((e as Error).message);
          }
        }}
      />
    </div>
  );
}
