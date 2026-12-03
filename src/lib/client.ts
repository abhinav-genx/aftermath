"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public data: unknown,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  const res = await fetch(path, {
    method: opts.method ?? (opts.body !== undefined || opts.form ? "POST" : "GET"),
    headers: opts.form ? undefined : { "Content-Type": "application/json" },
    body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("/api/auth/") && typeof window !== "undefined") {
    // session missing or expired → back to sign-in, returning here afterwards
    const next = window.location.pathname + window.location.search;
    window.location.href = `/login${next && next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}`;
  }
  if (!res.ok) throw new ApiError((data as { error?: string }).error ?? res.statusText, res.status, data);
  return data as T;
}

export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const my = ++seq.current;
    setLoading(true);
    try {
      const d = await api<T>(path);
      if (my === seq.current) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (my === seq.current) setError((e as Error).message);
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, loading, reload: load, setData };
}

export interface StepEvent {
  id: string;
  seq: number;
  phase: string;
  kind: string;
  title: string;
  detail: unknown;
  model: string | null;
  durationMs: number | null;
  createdAt: string;
}

/** Subscribe to a run's real execution events over SSE. */
export function useRunEvents(runId: string | null) {
  const [steps, setSteps] = useState<StepEvent[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!runId) return;
    setSteps([]);
    setStatus(null);
    const es = new EventSource(`/api/runs/${runId}/events`);
    setLive(true);
    es.addEventListener("step", (e) => {
      const s = JSON.parse((e as MessageEvent).data) as StepEvent;
      setSteps((prev) => (prev.some((p) => p.seq === s.seq) ? prev : [...prev, s]));
    });
    es.addEventListener("status", (e) => setStatus(JSON.parse((e as MessageEvent).data).status));
    es.addEventListener("end", () => {
      es.close();
      setLive(false);
    });
    es.onerror = () => {
      es.close();
      setLive(false);
    };
    return () => es.close();
  }, [runId, tick]);
  return { steps, status, live, resubscribe: () => setTick((t) => t + 1) };
}
