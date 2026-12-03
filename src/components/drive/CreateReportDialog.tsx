"use client";
/** "Create with AI": generate a report from files in the drive that stays in sync with them. */
import { useEffect, useMemo, useState } from "react";
import { Check, Lock, RefreshCw, Search, ShieldCheck, Sparkles } from "lucide-react";
import { api } from "@/lib/client";
import { cn } from "@/lib/utils";
import { Dialog } from "@/components/ui/overlay";
import { useAppStatus } from "@/components/shell/Shell";
import { useDrive } from "./DriveProvider";
import { FileIcon } from "./icons";

interface PickFile {
  id: string;
  title: string;
  file_name: string | null;
  file_format: string;
  origin: string;
  index_status: string;
  folder_name: string | null;
  facts: number;
}

const PRESETS: { key: string; label: string; title: string; brief: string }[] = [
  {
    key: "exec",
    label: "Executive summary",
    title: "Executive summary",
    brief: "Write a one-page executive summary of the key facts, decisions and figures in these files for a busy leadership team. Use short sections and bullet points.",
  },
  {
    key: "investor",
    label: "Investor update",
    title: "Investor update",
    brief: "Write an investor update covering pricing, revenue projections, traction targets and positioning. Lead with the headline numbers.",
  },
  {
    key: "sales",
    label: "Sales one-pager",
    title: "Sales one-pager",
    brief: "Write a customer-facing one-pager describing the product, its pricing and the key benefits. Keep it persuasive but strictly factual.",
  },
  { key: "custom", label: "Custom", title: "", brief: "" },
];

const DECK_PRESETS: typeof PRESETS = [
  {
    key: "pitch",
    label: "Investor pitch",
    title: "Investor pitch deck",
    brief: "Build an investor pitch deck: problem, business model and pricing, headline metrics, revenue chart, traction targets and the ask.",
  },
  {
    key: "board",
    label: "Board update",
    title: "Board update",
    brief: "Build a board update deck with the headline numbers, a revenue chart, pricing and key decisions, ending with next steps.",
  },
  {
    key: "sales",
    label: "Sales deck",
    title: "Sales deck",
    brief: "Build a customer-facing sales deck: the problem, the product, pricing and plans, key benefits and a closing call to action.",
  },
  { key: "custom", label: "Custom", title: "", brief: "" },
];

const CHART_PRESETS: typeof PRESETS = [
  { key: "revenue", label: "Revenue chart", title: "Revenue chart", brief: "A clean bar chart of the revenue figures or projections in these files, with a one-line subtitle." },
  { key: "kpi", label: "KPI cards", title: "Key metrics", brief: "Headline KPI cards (2–4) with the most important numbers in these files: price, revenue, users or targets." },
  { key: "pricing", label: "Pricing comparison", title: "Plan pricing", brief: "Compare the prices of the plans or products in these files as a bar chart." },
  { key: "custom", label: "Custom", title: "", brief: "" },
];

type Aspect = "16:9" | "1:1" | "4:5" | "9:16";
const AI_PRESETS: (typeof PRESETS[number] & { aspect: Aspect })[] = [
  { key: "hero", label: "Website hero", title: "Website hero image", aspect: "16:9", brief: "A website hero banner for the product: aspirational, modern and trustworthy, with the product name as headline and the current price." },
  { key: "social", label: "Social post", title: "Social media post", aspect: "1:1", brief: "A square social media post announcing the product and its price to its target customers. Bright, friendly and eye-catching." },
  { key: "ad", label: "Launch ad", title: "Launch ad", aspect: "4:5", brief: "A portrait launch ad for the product, highlighting the main benefit and the price, for Instagram and Facebook feeds." },
  { key: "custom", label: "Custom", title: "", brief: "", aspect: "16:9" },
];

const ASPECTS: { key: Aspect; label: string; w: number; h: number }[] = [
  { key: "16:9", label: "Landscape", w: 22, h: 12.4 },
  { key: "1:1", label: "Square", w: 16, h: 16 },
  { key: "4:5", label: "Portrait", w: 14, h: 17.5 },
  { key: "9:16", label: "Story", w: 10.5, h: 18.6 },
];

type Kind = "report" | "deck" | "chart_image" | "ai_image";
const KINDS: [Kind, string, string, string][] = [
  ["report", "Document", "A written report (.md)", "md"],
  ["deck", "Slide deck", "Presentation with charts (.pptx)", "pptx"],
  ["chart_image", "Chart image", "Chart or KPI cards drawn from data (.png)", "png"],
  ["ai_image", "AI image", "Gemini-generated visual with live text (.png)", "png"],
];
const presetsFor = (k: Kind) => (k === "deck" ? DECK_PRESETS : k === "chart_image" ? CHART_PRESETS : k === "ai_image" ? AI_PRESETS : PRESETS);
const extFor = (k: Kind) => KINDS.find((x) => x[0] === k)![3];

const POLICIES = [
  { key: "review", label: "Review changes", hint: "When a source changes, updates are proposed for your approval.", icon: ShieldCheck },
  { key: "auto", label: "Auto-update", hint: "Verified, safe updates are applied automatically.", icon: RefreshCw },
  { key: "freeze", label: "Freeze", hint: "Never edited. Marked outdated when sources change.", icon: Lock },
] as const;

export function CreateReportDialog() {
  const { createDialog, closeCreate, trackGeneration, bump } = useDrive();
  const { status } = useAppStatus();
  const [files, setFiles] = useState<PickFile[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<Kind>("report");
  const [aspect, setAspect] = useState<Aspect>("16:9");
  const isImage = kind === "chart_image" || kind === "ai_image";
  const [preset, setPreset] = useState("exec");
  const [title, setTitle] = useState(PRESETS[0].title);
  const [brief, setBrief] = useState(PRESETS[0].brief);
  const [tier, setTier] = useState<"flash" | "pro">("flash");
  const [policy, setPolicy] = useState<"review" | "auto" | "freeze">("review");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!createDialog.open) return;
    setSelected(new Set(createDialog.sourceIds));
    setErr(null);
    setBusy(false);
    setQ("");
    api<{ files: PickFile[] }>("/api/drive/files")
      .then((r) => setFiles(r.files))
      .catch((e) => setErr((e as Error).message));
  }, [createDialog.open, createDialog.sourceIds]);

  const shown = useMemo(() => (files ?? []).filter((f) => !q || `${f.title} ${f.folder_name ?? ""}`.toLowerCase().includes(q.toLowerCase())), [files, q]);

  async function submit() {
    setErr(null);
    if (!title.trim()) return setErr("Give the document a name.");
    if (brief.trim().length < 3) return setErr(`Describe what Gemini should ${isImage ? "design" : "write"}.`);
    if (!selected.size) return setErr("Select at least one source file.");
    setBusy(true);
    try {
      const r = await api<{ id: string }>("/api/artifacts", {
        body: { title: title.trim(), instructions: brief.trim(), sourceDocumentIds: [...selected], folderId: createDialog.folderId, tier, policy, kind, aspect },
      });
      trackGeneration(r.id, `${title.trim()}.${extFor(kind)}`);
      bump();
      closeCreate();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={createDialog.open}
      onClose={closeCreate}
      width={760}
      title={
        <span className="flex items-center gap-2">
          <Sparkles className="h-5 w-5" /> Create with AI
        </span>
      }
      footer={
        <>
          <span className="mr-auto self-center text-[12px] text-muted">
            {selected.size} source file{selected.size === 1 ? "" : "s"} · {tier === "pro" ? "Gemini Pro tier" : "Gemini Flash"}
          </span>
          <button onClick={closeCreate} className="h-9 cursor-pointer rounded-md px-4 text-[13px] font-medium text-text hover:bg-raised">
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={busy || !status?.gemini.configured}
            className="flex h-9 cursor-pointer items-center gap-1.5 rounded-md bg-text px-4 text-[13px] font-medium text-white hover:bg-[#27272a] disabled:opacity-40"
          >
            <Sparkles className="h-4 w-4" /> {busy ? "Starting…" : "Create"}
          </button>
        </>
      }
    >
      {!status?.gemini.configured && <div className="mb-3 rounded-md bg-amber/[0.07] px-3 py-2 text-[12.5px] text-amber">Gemini is not configured — set GEMINI_API_KEY to create documents with AI.</div>}
      <div className="grid gap-5 md:grid-cols-[1fr_300px]">
        <div className="space-y-4">
          <div>
            <div className="mb-1.5 text-[12px] font-medium text-text">Create</div>
            <div className="grid grid-cols-2 gap-2">
              {KINDS.map(([k, label, hint, ext]) => (
                <button
                  key={k}
                  onClick={() => {
                    setKind(k);
                    const first = presetsFor(k)[0];
                    setPreset(first.key);
                    setTitle(first.title);
                    setBrief(first.brief);
                    if ("aspect" in first) setAspect(first.aspect as Aspect);
                    else setAspect("16:9");
                  }}
                  className={cn("flex cursor-pointer items-center gap-2.5 rounded-lg border p-2.5 text-left", kind === k ? "border-text ring-1 ring-text" : "border-line-2 hover:bg-raised")}
                >
                  <FileIcon format={ext} size={24} />
                  <span>
                    <span className="block text-[13px] font-medium text-text">{label}</span>
                    <span className="block text-[11.5px] text-muted">{hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="mb-1.5 text-[12px] font-medium text-text">Type</div>
            <div className="flex flex-wrap gap-1.5">
              {presetsFor(kind).map((p) => (
                <button
                  key={p.key}
                  onClick={() => {
                    setPreset(p.key);
                    if (p.key !== "custom") {
                      setTitle(p.title);
                      setBrief(p.brief);
                      if ("aspect" in p) setAspect(p.aspect as Aspect);
                    }
                  }}
                  className={cn("h-8 cursor-pointer rounded-full border px-3 text-[12.5px]", preset === p.key ? "border-text bg-text text-white" : "border-line-2 text-text hover:bg-raised")}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          {isImage && (
            <div>
              <div className="mb-1.5 text-[12px] font-medium text-text">Size</div>
              <div className="flex gap-2">
                {ASPECTS.map((a) => (
                  <button
                    key={a.key}
                    onClick={() => setAspect(a.key)}
                    className={cn("flex h-[62px] flex-1 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border", aspect === a.key ? "border-text ring-1 ring-text" : "border-line-2 hover:bg-raised")}
                  >
                    <span className="flex h-[20px] items-center">
                      <span className="block rounded-[2px] border-[1.5px] border-text" style={{ width: a.w, height: a.h }} />
                    </span>
                    <span className="text-[11.5px] text-text">
                      {a.label} <span className="text-muted">{a.key}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <label className="block">
            <span className="mb-1.5 block text-[12px] font-medium text-text">{kind === "deck" ? "Deck name" : isImage ? "Image name" : "Document name"}</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} className="h-10 w-full rounded-md border border-line-2 px-3 text-[14px] outline-none focus:border-text focus:ring-2 focus:ring-text/10" />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[12px] font-medium text-text">What should Gemini {isImage ? "design" : "write"}?</span>
            <textarea
              value={brief}
              onChange={(e) => {
                setBrief(e.target.value);
                setPreset("custom");
              }}
              rows={4}
              maxLength={4000}
              className="w-full rounded-md border border-line-2 px-3 py-2 text-[13.5px] leading-relaxed outline-none focus:border-text focus:ring-2 focus:ring-text/10"
            />
          </label>
          <div>
            <div className="mb-1.5 text-[12px] font-medium text-text">When the sources change</div>
            <div className="grid gap-2 sm:grid-cols-3">
              {POLICIES.map((p) => {
                const Icon = p.icon;
                return (
                  <button
                    key={p.key}
                    onClick={() => setPolicy(p.key)}
                    className={cn("cursor-pointer rounded-lg border p-2.5 text-left", policy === p.key ? "border-text ring-1 ring-text" : "border-line-2 hover:bg-raised")}
                  >
                    <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-text">
                      <Icon className="h-3.5 w-3.5" /> {p.label}
                    </div>
                    <div className="mt-1 text-[11.5px] leading-snug text-muted">{p.hint}</div>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex items-center gap-4 text-[12.5px]">
            <span className="font-medium text-text">Quality</span>
            {(["flash", "pro"] as const).map((t) => (
              <label key={t} className="flex cursor-pointer items-center gap-1.5 text-text">
                <input type="radio" checked={tier === t} onChange={() => setTier(t)} className="accent-black" />
                {t === "flash" ? "Standard (Gemini Flash)" : "Highest (Gemini Pro tier)"}
              </label>
            ))}
          </div>
        </div>
        <div className="flex min-h-[340px] flex-col rounded-lg border border-line">
          <div className="border-b border-line p-2">
            <div className="mb-1.5 px-1 text-[12px] font-medium text-text">Sources</div>
            <div className="flex h-8 items-center gap-2 rounded-md bg-raised px-2">
              <Search className="h-3.5 w-3.5 text-muted" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files" className="flex-1 bg-transparent text-[12.5px] outline-none" />
            </div>
          </div>
          <div className="max-h-[300px] flex-1 overflow-y-auto p-1">
            {!files && <div className="p-4 text-center text-[12px] text-muted">Loading files…</div>}
            {files && !files.length && <div className="p-4 text-center text-[12px] text-muted">Your drive is empty — upload files first.</div>}
            {shown.map((f) => {
              const on = selected.has(f.id);
              const disabled = f.index_status === "indexing";
              return (
                <button
                  key={f.id}
                  disabled={disabled}
                  onClick={() =>
                    setSelected((s) => {
                      const n = new Set(s);
                      if (n.has(f.id)) n.delete(f.id);
                      else n.add(f.id);
                      return n;
                    })
                  }
                  className={cn("flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left disabled:cursor-default disabled:opacity-40", on ? "bg-raised" : "hover:bg-panel-2")}
                >
                  <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded border", on ? "border-text bg-text text-white" : "border-line-2")}>{on && <Check className="h-3 w-3" />}</span>
                  <FileIcon format={f.file_format} size={18} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] text-text">{f.file_name ?? f.title}</span>
                    <span className="block truncate text-[11px] text-muted">
                      {f.folder_name ?? "My Files"} · {disabled ? "indexing…" : `${f.facts} facts`}
                      {f.origin === "generated" ? " · AI-generated" : ""}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      {err && <p className="mt-3 text-[12.5px] text-red">{err}</p>}
      <p className="mt-3 text-[11.5px] leading-relaxed text-faint">
        {kind === "ai_image" &&
          "Gemini paints the picture without any text; AfterMath draws the headline and price on top and keeps them in sync. If a change alters the concept, a new picture is proposed for your approval. "}
        {kind === "chart_image" && "The chart is drawn from the linked numbers, so it is redrawn exactly whenever a source value changes. "}
        Gemini writes only from the selected files. Every number — including chart data — is linked to the fact it came from, so when a source file changes AfterMath
        recalculates the numbers exactly and asks Gemini to revise only the sentences that depend on the change.
      </p>
    </Dialog>
  );
}
