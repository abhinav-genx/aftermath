"use client";
import { useEffect, useState } from "react";
import { KeyRound, Save, ScrollText, SlidersHorizontal } from "lucide-react";
import { api, useApi } from "@/lib/client";
import { Badge, Button, Card, CardHeader, ErrorNote, Input, PageHeader, Spinner, Switch } from "@/components/ui";
import { timeAgo } from "@/lib/utils";
import { ChangePasswordDialog } from "@/components/ChangePasswordDialog";

interface Budget {
  maxTokens: number;
  maxModelCalls: number;
  maxCostUsd: number;
  maxDurationMs: number;
  maxIterations: number;
  maxRetries: number;
  confidenceThreshold: number;
  allowPro: boolean;
  useCache: boolean;
  concurrency: number;
}
interface Settings {
  budget: Budget;
  models: { flash: string; pro: string; embedding: string };
  pricing: Record<string, { input: number; output: number; cached: number }>;
  geminiConfigured: boolean;
  embeddingDims: number;
  flashThinking: string;
  maxUploadBytes: number;
}

const FIELDS: { key: keyof Budget; label: string; step?: number; hint: string }[] = [
  { key: "maxTokens", label: "Max tokens per execution", hint: "input + output + thinking" },
  { key: "maxModelCalls", label: "Max model calls", hint: "Gemini requests per run" },
  { key: "maxCostUsd", label: "Max estimated cost (USD)", step: 0.01, hint: "from the configurable price table" },
  { key: "maxDurationMs", label: "Max duration (ms)", hint: "wall-clock" },
  { key: "maxIterations", label: "Max agent iterations", hint: "function-calling loop steps" },
  { key: "maxRetries", label: "Max retries / escalations", hint: "Flash → Pro escalation counts as one" },
  { key: "confidenceThreshold", label: "Safe-patch confidence threshold", step: 0.05, hint: "0–1" },
  { key: "concurrency", label: "Concurrency", hint: "independent sections patched in parallel" },
];

export default function SettingsPage() {
  const { data, reload } = useApi<Settings>("/api/settings");
  const { data: audit } = useApi<{ logs: { id: string; actor: string; action: string; target_type: string | null; target_id: string | null; created_at: string }[] }>("/api/audit");
  const [b, setB] = useState<Budget | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pw, setPw] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (data) setB(data.budget);
  }, [data]);

  async function save() {
    if (!b) return;
    setBusy("save");
    setErr(null);
    try {
      await api("/api/settings", { method: "PUT", body: b });
      setMsg("Budget saved — applies to new runs.");
      reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!data || !b)
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  return (
    <div>
      <PageHeader title="Settings" description="Models, budgets and workspace controls. API keys are read server-side from the environment and never sent to the browser." />
      <ErrorNote>{err}</ErrorNote>
      {msg && <div className="mb-4 rounded-lg border border-green/30 bg-green/5 px-3 py-2 text-xs text-green">{msg}</div>}
      <div className="mb-5 flex items-center justify-between rounded-xl border border-line bg-panel px-5 py-4">
        <div>
          <div className="text-[13.5px] font-semibold text-text">Account security</div>
          <div className="text-[12.5px] text-muted">Changing your password signs out your other sessions.</div>
        </div>
        <Button variant="secondary" onClick={() => setPw(true)}>
          Change password
        </Button>
      </div>
      {pw && (
        <ChangePasswordDialog
          onClose={() => setPw(false)}
          onDone={() => {
            setPw(false);
            setMsg("Password changed.");
          }}
        />
      )}
      <div className="grid gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader title="Gemini" icon={<KeyRound className="h-4 w-4" />} description="Configured via .env.local (GEMINI_API_KEY, GEMINI_*_MODEL)" />
          <div className="space-y-2 p-4 text-[13px]">
            <Row k="Status" v={data.geminiConfigured ? <Badge tone="green">connected</Badge> : <Badge tone="amber">not configured — deterministic engine only</Badge>} />
            <Row k="Flash model (routine)" v={<span className="mono">{data.models.flash}</span>} />
            <Row k="Pro model (escalation)" v={<span className="mono">{data.models.pro}</span>} />
            <Row k="Embedding model" v={<span className="mono">{data.models.embedding} · {data.embeddingDims} dims</span>} />
            <Row k="Flash thinking level" v={<span className="mono">{data.flashThinking || "model default"}</span>} />
            <Row k="Upload limit" v={`${Math.round(data.maxUploadBytes / 1024)} KB`} />
            <div className="pt-2 text-[11px] font-medium uppercase tracking-wider text-faint">Price table (USD / 1M tokens) — estimates, not billing</div>
            <table className="w-full text-xs">
              <thead className="text-faint">
                <tr>
                  <th className="py-1 text-left font-normal">model</th>
                  <th className="text-right font-normal">input</th>
                  <th className="text-right font-normal">output</th>
                  <th className="text-right font-normal">cached</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(data.pricing).map(([m, p]) => (
                  <tr key={m} className="border-t border-line">
                    <td className="mono py-1 text-muted">{m}</td>
                    <td className="text-right tabular-nums">${p.input}</td>
                    <td className="text-right tabular-nums">${p.output}</td>
                    <td className="text-right tabular-nums">${p.cached}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-[11px] text-faint">Override with GEMINI_PRICING_JSON. Verify against the official pricing page before quoting costs.</p>
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Execution budget (Governor)"
            icon={<SlidersHorizontal className="h-4 w-4" />}
            description="Runs pause safely when a limit is reached"
            actions={
              <Button size="sm" variant="primary" onClick={save} loading={busy === "save"}>
                <Save className="h-3.5 w-3.5" /> Save
              </Button>
            }
          />
          <div className="grid gap-3 p-4 md:grid-cols-2">
            {FIELDS.map((f) => (
              <label key={f.key} className="block">
                <div className="mb-1 text-xs text-text">{f.label}</div>
                <Input type="number" step={f.step ?? 1} value={String(b[f.key])} onChange={(e) => setB({ ...b, [f.key]: Number(e.target.value) })} />
                <div className="mt-0.5 text-[10.5px] text-faint">{f.hint}</div>
              </label>
            ))}
            <Switch checked={b.allowPro} onChange={(v) => setB({ ...b, allowPro: v })} label="Allow escalation to Pro" />
            <Switch checked={b.useCache} onChange={(v) => setB({ ...b, useCache: v })} label="Reuse verified cached results" />
          </div>
        </Card>


        <Card>
          <CardHeader title="Audit log" icon={<ScrollText className="h-4 w-4" />} description="Every mutation, approval, commit and rollback" />
          <div className="max-h-[320px] divide-y divide-line overflow-auto">
            {audit?.logs.map((l) => (
              <div key={l.id} className="flex items-center justify-between px-4 py-1.5 text-[11.5px]">
                <span>
                  <span className="mono text-text">{l.action}</span> <span className="text-faint">by {l.actor}</span>
                  {l.target_id && <span className="mono ml-1 text-faint">{l.target_id.slice(0, 20)}</span>}
                </span>
                <span className="text-[10px] text-faint">{timeAgo(l.created_at)}</span>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line pb-2">
      <span className="text-muted">{k}</span>
      <span className="text-right text-text">{v}</span>
    </div>
  );
}
