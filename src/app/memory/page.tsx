"use client";
import { useState } from "react";
import { Bot, Brain, Database, FileStack, History, Send, Workflow } from "lucide-react";
import { api, useApi } from "@/lib/client";
import { Badge, Button, Card, CardHeader, ErrorNote, Input, PageHeader, Spinner, Stat } from "@/components/ui";
import { ORIGIN_META, fmtMs, fmtNum, timeAgo } from "@/lib/utils";
import { useAppStatus } from "@/components/shell/Shell";

interface MemoryOverview {
  semantic: { facts: number; entities: number; relationships: number; candidates: number };
  artifact: { documents: number; versions: number; sections: number };
  episodic: { id: string; title: string; kind: string; stale: number; stale_reason: string | null; created_at: string; content: Record<string, unknown> }[];
  procedural: { id: string; title: string; kind: string; uses: number; content: Record<string, unknown> }[];
  cache: { entries: number; valid: number; invalid: number; hits: number; tokens_saved: number };
}

interface ContextPack {
  task: string;
  retrieval: string;
  approxTokens: number;
  items: {
    node: { id: string; type: string; label: string; content: string; evidence: string | null; status: string; origin: string; document: string | null; value: { display?: string; amount: number } | null };
    score: number;
    dependencies: { id: string; label: string; type: string }[];
    dependents: { id: string; label: string; type: string }[];
  }[];
  staleMemories: { id: string; title: string; reason: string | null }[];
}

interface AskResult {
  answer: string;
  trace: { name: string; args: unknown; result: unknown }[];
  iterations: number;
  durationMs: number;
}

export default function MemoryPage() {
  const { data } = useApi<MemoryOverview>("/api/memory");
  const { status } = useAppStatus();
  const [task, setTask] = useState("Update the investor pitch revenue slide");
  const [pack, setPack] = useState<ContextPack | null>(null);
  const [q, setQ] = useState("If the Pro monthly price changes, which documents and numbers are affected?");
  const [ask, setAsk] = useState<AskResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function retrieve() {
    setBusy("ctx");
    setErr(null);
    try {
      setPack(await api<ContextPack>("/api/memory/retrieve", { body: { task, k: 6 } }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function askAgent() {
    setBusy("ask");
    setErr(null);
    setAsk(null);
    try {
      setAsk(await api<AskResult>("/api/agents/ask", { body: { question: q } }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader
        title="Memory"
        description="Persistent agent memory in four layers. Every memory records the node hashes it depended on, so a fact change marks downstream memories and cached results stale instead of silently serving them."
      />
      {!data ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Semantic" value={fmtNum(data.semantic.facts)} icon={<Brain className="h-3.5 w-3.5" />} hint={`facts · ${data.semantic.relationships} relationships · ${data.semantic.candidates} candidates`} />
            <Stat label="Episodic" value={fmtNum(data.episodic.length)} icon={<History className="h-3.5 w-3.5" />} hint={`executions · ${data.episodic.filter((e) => e.stale).length} stale`} />
            <Stat label="Artifact" value={fmtNum(data.artifact.versions)} icon={<FileStack className="h-3.5 w-3.5" />} hint={`versions of ${data.artifact.documents} docs · ${data.artifact.sections} sections`} />
            <Stat label="Procedural" value={fmtNum(data.procedural.length)} icon={<Workflow className="h-3.5 w-3.5" />} hint={`verified workflows · cache ${data.cache.valid}/${data.cache.entries} valid`} />
          </div>
          <ErrorNote>{err}</ErrorNote>

          <div className="grid gap-5 xl:grid-cols-2">
            <Card>
              <CardHeader
                title="Agent Context API"
                description={<span className="mono">POST /api/memory/retrieve {"{ task }"}</span>}
                icon={<Database className="h-4 w-4" />}
              />
              <div className="space-y-3 p-4">
                <div className="flex gap-2">
                  <Input value={task} onChange={(e) => setTask(e.target.value)} placeholder="Describe a task…" />
                  <Button variant="primary" onClick={retrieve} loading={busy === "ctx"}>
                    Retrieve
                  </Button>
                </div>
                <p className="text-[11px] text-faint">
                  Returns only the relevant facts plus their 1-hop dependency neighbourhood with provenance — not the whole workspace. Uses Gemini embeddings when configured, lexical retrieval otherwise.
                </p>
                {pack && (
                  <div className="space-y-2">
                    <div className="flex gap-2 text-[11px] text-muted">
                      <Badge tone={pack.retrieval === "embedding" ? "violet" : "amber"}>{pack.retrieval}</Badge>
                      {pack.items.length} items · ≈{fmtNum(pack.approxTokens)} tokens of context
                    </div>
                    {pack.items.map((i) => (
                      <div key={i.node.id} className="rounded-lg border border-line bg-panel-2 p-2.5">
                        <div className="flex items-center justify-between text-[12.5px]">
                          <span className="text-text">{i.node.label}</span>
                          <span className="flex items-center gap-1.5">
                            <Badge>{i.node.type}</Badge>
                            <Badge tone={ORIGIN_META[i.node.origin]?.tone}>{i.node.origin}</Badge>
                            <span className="text-[10px] text-faint">{i.score.toFixed(3)}</span>
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-muted">
                          {i.node.document} {i.node.value?.display && <span className="mono text-text">· {i.node.value.display}</span>} {i.node.status === "synchronized" && <span className="text-green">· synchronized</span>}
                        </div>
                        {(i.dependencies.length > 0 || i.dependents.length > 0) && (
                          <div className="mt-1 text-[10.5px] text-faint">
                            {i.dependencies.length > 0 && <>depends on: {i.dependencies.map((d) => d.label).join(", ")} </>}
                            {i.dependents.length > 0 && <>· used by: {i.dependents.map((d) => d.label).slice(0, 4).join(", ")}</>}
                          </div>
                        )}
                      </div>
                    ))}
                    {pack.staleMemories.length > 0 && (
                      <div className="rounded-lg border border-amber/30 bg-amber/5 p-2.5 text-[11px] text-amber">
                        Stale memories (do not reuse): {pack.staleMemories.map((m) => m.title).join("; ")}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Card>

            <Card>
              <CardHeader title="Agent console" description="Gemini answers via controlled, read-only function calls" icon={<Bot className="h-4 w-4" />} />
              <div className="space-y-3 p-4">
                <div className="flex gap-2">
                  <Input value={q} onChange={(e) => setQ(e.target.value)} />
                  <Button variant="cyan" onClick={askAgent} loading={busy === "ask"} disabled={!status?.gemini.configured}>
                    <Send className="h-3.5 w-3.5" /> Ask
                  </Button>
                </div>
                {!status?.gemini.configured && <p className="text-[11px] text-amber">Requires GEMINI_API_KEY — the console never fakes answers.</p>}
                {ask && (
                  <div className="space-y-2">
                    <div className="space-y-1">
                      {ask.trace.map((t, i) => (
                        <div key={i} className="mono rounded-md border border-line bg-panel-2 px-2 py-1 text-[10.5px] text-muted">
                          <span className="text-cyan">{t.name}</span>({JSON.stringify(t.args)}) → {JSON.stringify(t.result).slice(0, 140)}…
                        </div>
                      ))}
                    </div>
                    <div className="whitespace-pre-wrap rounded-lg border border-line bg-panel-2 p-3 text-[12.5px] leading-relaxed text-text">{ask.answer || "(no answer)"}</div>
                    <div className="text-[10.5px] text-faint">
                      {ask.trace.length} tool calls · {ask.iterations} iterations · {fmtMs(ask.durationMs)}
                    </div>
                  </div>
                )}
              </div>
            </Card>
          </div>

          <div className="grid gap-5 xl:grid-cols-2">
            <Card>
              <CardHeader title="Episodic memory" description="Execution history: task, nodes consumed, artifacts, models, tokens, validation" icon={<History className="h-4 w-4" />} />
              <div className="max-h-[420px] divide-y divide-line overflow-auto">
                {data.episodic.map((e) => (
                  <div key={e.id} className="px-4 py-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-text">{e.title}</span>
                      <span className="flex items-center gap-1.5">
                        {e.stale ? <Badge tone="amber" title={e.stale_reason ?? ""}>stale</Badge> : <Badge tone="green">current</Badge>}
                        <span className="text-[10px] text-faint">{timeAgo(e.created_at)}</span>
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-muted">
                      models: {((e.content.models as string[]) ?? []).join(", ") || "none (deterministic)"} · validation: {String(e.content.validation ?? "—")} · {fmtMs(Number(e.content.durationMs ?? 0))}
                    </div>
                    {e.stale ? <div className="text-[10.5px] text-amber">{e.stale_reason}</div> : null}
                  </div>
                ))}
                {!data.episodic.length && <div className="p-4 text-xs text-faint">No executions recorded yet.</div>}
              </div>
            </Card>
            <Card>
              <CardHeader title="Procedural memory" description="Verified, reusable workflows" icon={<Workflow className="h-4 w-4" />} />
              <div className="divide-y divide-line">
                {data.procedural.map((p) => (
                  <div key={p.id} className="px-4 py-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-text">{p.title}</span>
                      <Badge tone="violet">{p.uses} successful uses</Badge>
                    </div>
                    <ol className="mt-1.5 list-decimal space-y-0.5 pl-4 text-[11px] text-muted">
                      {((p.content.steps as string[]) ?? []).map((s) => (
                        <li key={s}>{s}</li>
                      ))}
                    </ol>
                  </div>
                ))}
                {!data.procedural.length && <div className="p-4 text-xs text-faint">Procedures are recorded after a successful commit.</div>}
              </div>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
