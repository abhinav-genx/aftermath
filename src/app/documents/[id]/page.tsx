"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowLeft, Bot, ChevronRight, Download, Edit3, Sparkles, Eye, GitCommitHorizontal, History, Link2, RefreshCw, Save, Shield, Trash2 } from "lucide-react";
import { api, useApi } from "@/lib/client";
import { Badge, Button, Card, CardHeader, ErrorNote, PageHeader, Spinner, Tabs, Textarea } from "@/components/ui";
import { DiffView } from "@/components/DiffView";
import { ArtifactPanel } from "@/components/ArtifactPanel";
import { TagPeople } from "@/components/TagPeople";
import { DeckViewer } from "@/components/deck/DeckViewer";
import { ImageViewer } from "@/components/image/ImageViewer";
import { ORIGIN_META, cn, timeAgo } from "@/lib/utils";
import { useAppStatus } from "@/components/shell/Shell";

interface Fact {
  id: string;
  type: string;
  key: string | null;
  label: string;
  content: string;
  value: { amount: number; kind: string; role: string; display?: string; formula?: unknown } | null;
  sourceSectionId: string | null;
  evidence: string | null;
  origin: string;
  status: string;
  confidence: number;
  verification: string;
}
interface DocDetail {
  document: {
    id: string;
    title: string;
    content: string;
    current_version: number;
    authoritative: number;
    doc_type: string;
    index_method: string;
    origin: string;
    file_name: string | null;
    file_format: string;
    index_status: string;
    index_error: string | null;
  };
  breadcrumb: { id: string; name: string }[];
  hasOriginal: boolean;
  artifact: { id: string; status: string; policy: string } | null;
  sections: { node_id: string; heading: string; content: string; content_hash: string; position: number }[];
  facts: Fact[];
  edges: { id: string; type: string; status: string; confidence: number; evidence: string | null; from_id: string; to_id: string; from_label: string; to_label: string; from_title?: string; to_title?: string; origin: string }[];
  versions: { version: number; created_by: string; reason: string | null; created_at: string; size: number; run_id: string | null }[];
  changes: { id: string; classification: string; previous_value: string | null; updated_value: string | null; created_at: string }[];
}
interface UpdateResult {
  noop: boolean;
  fromVersion: number;
  toVersion: number;
  unchangedSections: number;
  modifiedSections: number;
  addedSections: string[];
  removedSections: number;
  invalidatedCache: number;
  staleMemories: number;
  changeEvents: { id: string; classification: string; previous_value: string | null; updated_value: string | null; affected_fact_ids: string }[];
  autoRun: { runId: string; artifacts: string[] } | null;
}

export default function DocumentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { status, user } = useAppStatus();
  const { data, reload, error } = useApi<DocDetail>(`/api/documents/${id}`);
  const [tab, setTab] = useState<"view" | "edit" | "facts" | "history">("view");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateResult | null>(null);
  const [compare, setCompare] = useState<{ version: number; content: string } | null>(null);

  useEffect(() => {
    if (data) setDraft(data.document.content);
  }, [data]);
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("edit") === "1") setTab("edit");
    else if (p.get("tab") === "facts") setTab("facts");
  }, []);
  // refresh while Gemini is still indexing this file
  useEffect(() => {
    if (data?.document.index_status !== "indexing") return;
    const t = setInterval(reload, 2500);
    return () => clearInterval(t);
  }, [data, reload]);

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!data)
    return (
      <div className="flex justify-center py-20">
        <Spinner />
      </div>
    );
  const d = data.document;
  const dirty = draft !== d.content;

  async function save() {
    setBusy("save");
    setErr(null);
    try {
      const r = await api<UpdateResult>(`/api/documents/${id}`, { method: "PATCH", body: { content: draft, expectedVersion: d.current_version } });
      setUpdate(r);
      setTab("view");
      reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function runAgent() {
    if (!update) return;
    setBusy("run");
    try {
      const ids = update.changeEvents.filter((e) => e.classification !== "formatting").map((e) => e.id);
      const r = await api<{ runId: string }>("/api/agents/execute", { body: { changeEventIds: ids } });
      router.push(`/runs/${r.runId}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(null);
    }
  }

  async function reindex() {
    setBusy("reindex");
    setErr(null);
    try {
      await api(`/api/documents/${id}/reindex`, { method: "POST" });
      reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!confirm(`Move "${d.file_name ?? d.title}" to the trash? You can restore it from Trash.`)) return;
    await api(`/api/drive/files/${id}`, { method: "PATCH", body: { trashed: true } });
    router.push("/");
  }

  async function showVersion(v: number) {
    const r = await api<{ content: string }>(`/api/documents/${id}?version=${v}`);
    setCompare({ version: v, content: r.content });
  }

  const meaningful = update?.changeEvents.filter((e) => e.classification !== "formatting") ?? [];
  const factsBySection = new Map<string, Fact[]>();
  for (const f of data.facts) factsBySection.set(f.sourceSectionId ?? "", [...(factsBySection.get(f.sourceSectionId ?? "") ?? []), f]);

  return (
    <div>
      <div className="mb-3 flex items-center gap-1 text-[13px] text-muted">
        <Link href="/" className="inline-flex items-center gap-1 rounded-full px-2 py-1 hover:bg-raised hover:text-text">
          <ArrowLeft className="h-3.5 w-3.5" /> My Files
        </Link>
        {data.breadcrumb.map((b) => (
          <span key={b.id} className="flex items-center gap-1">
            <ChevronRight className="h-3.5 w-3.5" />
            <Link href={`/?folder=${b.id}`} className="rounded-full px-2 py-1 hover:bg-raised hover:text-text">
              {b.name}
            </Link>
          </span>
        ))}
      </div>
      <PageHeader
        title={d.file_name ?? d.title}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {!!d.authoritative && (
              <Badge tone="violet">
                <Shield className="h-3 w-3" /> source of truth
              </Badge>
            )}
            <Badge>v{d.current_version}</Badge>
            {d.index_status === "indexing" && <Badge tone="cyan">Indexing with Gemini…</Badge>}
            {d.index_status === "failed" && <Badge tone="red" title={d.index_error ?? ""}>Indexing failed</Badge>}
            <Badge tone={ORIGIN_META[d.index_method]?.tone ?? "neutral"} title={ORIGIN_META[d.index_method]?.hint}>
              indexed: {d.index_method}
            </Badge>
            <span className="text-faint">{data.sections.length} sections · {data.facts.length} facts</span>
          </span>
        }
        actions={
          <>
            <a href={`/api/drive/files/${id}/download`} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line-2 bg-panel px-2.5 text-xs font-medium text-text hover:bg-raised">
              <Download className="h-3.5 w-3.5" /> {d.file_format === "pptx" ? "Download .pptx" : d.file_format === "png" ? "Download .png" : "Download"}
            </a>
            {(d.file_format === "pptx" || d.file_format === "png") && (
              <a href={`/api/drive/files/${id}/download?format=md`} className="inline-flex h-7 items-center rounded-md px-2 text-xs text-muted hover:bg-raised hover:text-text" title={`The structured Markdown the ${d.file_format === "png" ? "image" : "deck"} is stored as`}>
                Source
              </a>
            )}
            {data.hasOriginal && d.current_version > 1 && (
              <a href={`/api/drive/files/${id}/download?original=1`} className="inline-flex h-7 items-center rounded-md px-2 text-xs text-muted hover:bg-raised hover:text-text" title="Download the file exactly as it was uploaded">
                Original
              </a>
            )}
            <Button variant="ghost" size="sm" onClick={reindex} loading={busy === "reindex"} disabled={!status?.gemini.configured} title={status?.gemini.configured ? "Replace knowledge with live Gemini extraction" : "Requires GEMINI_API_KEY"}>
              <RefreshCw className="h-3.5 w-3.5" /> Re-index with Gemini
            </Button>
            <Button variant="ghost" size="sm" onClick={remove}>
              <Trash2 className="h-3.5 w-3.5" /> Move to trash
            </Button>
          </>
        }
      />
      <ErrorNote>{err}</ErrorNote>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <span className="text-[12px] text-muted">Tagged:</span>
        <TagPeople documentId={d.id} />
      </div>
      {data.artifact && <ArtifactPanel artifactId={data.artifact.id} reloadKey={d.current_version} />}

      {update?.autoRun && (
        <Card className="mb-5 border-text">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[13px]">
            <span className="flex items-center gap-2 text-text">
              <Sparkles className="h-4 w-4" />
              <span>
                <b>{update.autoRun.artifacts.length} AI-generated report{update.autoRun.artifacts.length > 1 ? "s" : ""}</b> depend on this file — AfterMath is updating{" "}
                {update.autoRun.artifacts.join(", ")}.
              </span>
            </span>
            <Link href={`/runs/${update.autoRun.runId}`} className="inline-flex h-8 items-center gap-1 rounded-full bg-text px-3 text-[12.5px] font-medium text-white hover:bg-[#27272a]">
              Watch the update <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </Card>
      )}

      {update && !update.noop && !update.autoRun && (
        <Card className="mb-5 border-amber/30">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="text-[13px]">
              <span className="font-semibold text-text">Saved v{update.fromVersion} → v{update.toVersion}.</span>{" "}
              <span className="text-muted">
                {update.unchangedSections} sections reused unchanged · {update.modifiedSections} modified · {update.addedSections.length} added · {update.removedSections} removed · {update.invalidatedCache} cached results invalidated
              </span>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {update.changeEvents.map((e) => (
                  <Badge key={e.id} tone={e.classification === "value_change" ? "amber" : e.classification === "formatting" ? "neutral" : "violet"}>
                    {e.classification.replace("_", " ")}
                    {e.previous_value && (
                      <span className="mono">
                        : {e.previous_value} → {e.updated_value}
                      </span>
                    )}
                  </Badge>
                ))}
              </div>
            </div>
            {meaningful.length > 0 ? (
              <Button variant="cyan" onClick={runAgent} loading={busy === "run"}>
                <Bot className="h-3.5 w-3.5" /> Analyze impact & run agent
              </Button>
            ) : (
              <span className="text-xs text-muted">Formatting-only change — nothing to propagate.</span>
            )}
          </div>
        </Card>
      )}

      <div className="mb-4 flex items-center justify-between">
        <Tabs
          value={tab}
          onChange={setTab}
          items={[
            { value: "view", label: <span className="flex items-center gap-1"><Eye className="h-3 w-3" /> Document</span> },
            { value: "edit", label: <span className="flex items-center gap-1"><Edit3 className="h-3 w-3" /> Edit</span> },
            { value: "facts", label: <span className="flex items-center gap-1"><Link2 className="h-3 w-3" /> Facts & dependencies</span> },
            { value: "history", label: <span className="flex items-center gap-1"><History className="h-3 w-3" /> History</span> },
          ]}
        />
        {tab === "edit" && (
          <div className="flex items-center gap-2">
            {dirty && <span className="text-xs text-amber">unsaved changes</span>}
            <Button variant="ghost" size="sm" onClick={() => setDraft(d.content)} disabled={!dirty}>
              Discard
            </Button>
            <Button variant="primary" size="sm" onClick={save} disabled={!dirty} loading={busy === "save"}>
              <Save className="h-3.5 w-3.5" /> Save & detect changes
            </Button>
          </div>
        )}
      </div>

      {tab === "view" && d.file_format === "pptx" && <DeckViewer markdown={d.content} />}

      {tab === "view" && d.file_format === "png" && d.origin === "generated" && <ImageViewer documentId={id} version={d.current_version} isAdmin={user?.role === "admin"} />}

      {tab === "view" && d.file_format !== "pptx" && !(d.file_format === "png" && d.origin === "generated") && (
        <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
          <Card className="p-6">
            <div className="prose-doc">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{d.content}</ReactMarkdown>
            </div>
          </Card>
          <Card className="h-fit">
            <CardHeader title="Sections" description="Content-hashed; unchanged sections keep their node ids" />
            <div className="divide-y divide-line">
              {data.sections.map((s) => (
                <div key={s.node_id} className="px-4 py-2">
                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="truncate text-text">{s.heading}</span>
                    <span className="mono text-[10px] text-faint">{s.content_hash.slice(0, 8)}</span>
                  </div>
                  <div className="text-[11px] text-faint">{(factsBySection.get(s.node_id) ?? []).length} facts</div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {tab === "edit" && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={28} spellCheck={false} className="mono text-[12.5px] leading-relaxed" />
          <div>
            <div className="mb-2 text-xs text-muted">Pending diff against v{d.current_version}</div>
            <DiffView original={d.content} replacement={draft} />
          </div>
        </div>
      )}

      {tab === "facts" && (
        <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
          <Card>
            <CardHeader title="Extracted knowledge" description="Every item keeps its exact source quote" />
            <div className="divide-y divide-line">
              {data.facts.map((f) => (
                <div key={f.id} className="px-4 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] text-text">{f.label}</span>
                    <span className="flex items-center gap-1.5">
                      {f.value && <Badge tone="cyan">{f.value.role}</Badge>}
                      <Badge>{f.type}</Badge>
                      <Badge tone={ORIGIN_META[f.origin]?.tone ?? "neutral"} title={ORIGIN_META[f.origin]?.hint}>
                        {f.origin}
                      </Badge>
                      {f.status === "synchronized" && <Badge tone="green">synced</Badge>}
                    </span>
                  </div>
                  {f.evidence && <div className="mt-1 border-l-2 border-line-2 pl-2 text-xs italic text-muted">“{f.evidence}”</div>}
                  <div className="mt-1 flex gap-3 text-[10.5px] text-faint">
                    {f.key && <span className="mono">{f.key}</span>}
                    {f.value && <span className="mono">= {f.value.display ?? f.value.amount}</span>}
                    <span>conf {f.confidence.toFixed(2)}</span>
                  </div>
                </div>
              ))}
              {!data.facts.length && <div className="p-4 text-xs text-faint">No facts extracted.</div>}
            </div>
          </Card>
          <Card className="h-fit">
            <CardHeader title="Dependencies" description="dependent → prerequisite, with evidence" />
            <div className="divide-y divide-line">
              {data.edges.map((e) => (
                <div key={e.id} className="px-4 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-text">{e.from_label}</span>
                    <span className="text-faint">({e.from_title})</span>
                    <Badge tone={e.status === "candidate" ? "blue" : "violet"}>{e.type}{e.status === "candidate" ? " · candidate" : ""}</Badge>
                    <span className="text-text">{e.to_label}</span>
                    <span className="text-faint">({e.to_title})</span>
                  </div>
                  {e.evidence && <div className="mt-1 text-faint">{e.evidence}</div>}
                  <div className="mt-0.5 text-[10px] text-faint">
                    origin {e.origin} · confidence {e.confidence.toFixed(2)}
                  </div>
                </div>
              ))}
              {!data.edges.length && <div className="p-4 text-xs text-faint">No dependencies.</div>}
            </div>
          </Card>
        </div>
      )}

      {tab === "history" && (
        <div className="grid gap-5 lg:grid-cols-[340px_1fr]">
          <Card className="h-fit">
            <CardHeader title="Versions" description="Full history is preserved; rollbacks create new versions" />
            <div className="divide-y divide-line">
              {data.versions.map((v) => (
                <button
                  key={v.version}
                  onClick={() => showVersion(v.version)}
                  className={cn("block w-full cursor-pointer px-4 py-2 text-left hover:bg-panel-2", compare?.version === v.version && "bg-panel-2")}
                >
                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="flex items-center gap-1.5 text-text">
                      <GitCommitHorizontal className="h-3.5 w-3.5 text-faint" /> v{v.version}
                    </span>
                    <span className="text-[10px] text-faint">{timeAgo(v.created_at)}</span>
                  </div>
                  <div className="truncate text-[11px] text-muted">
                    {v.created_by} — {v.reason}
                  </div>
                </button>
              ))}
            </div>
          </Card>
          <div>
            {compare ? (
              <>
                <div className="mb-2 text-xs text-muted">
                  v{compare.version} → current (v{d.current_version})
                </div>
                <DiffView original={compare.content} replacement={d.content} />
              </>
            ) : (
              <div className="pt-10 text-center text-xs text-faint">Select a version to compare it with the current document.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
