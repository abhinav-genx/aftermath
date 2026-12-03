"use client";
/**
 * Drive-wide client state: storage/folder metadata, the upload queue (persists across page
 * navigation, like a cloud drive's upload tray) and a change counter that listings watch.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";

export interface DriveMeta {
  storage: { used: number; quota: number; files: number; trash: number };
  folders: { id: string; name: string; parent_id: string | null }[];
  workspace: { id: string; name: string } | null;
}

export interface UploadItem {
  key: string;
  name: string;
  size: number;
  progress: number; // 0..1 of bytes sent
  status: "queued" | "uploading" | "indexing" | "generating" | "done" | "failed";
  kind?: "upload" | "generation";
  artifactId?: string;
  note?: string;
  error?: string;
  documentId?: string;
  facts?: number;
  method?: string;
}

const ACCEPT = ["pdf", "docx", "md", "markdown", "txt", "text"];
export const ACCEPT_ATTR = ".pdf,.docx,.md,.markdown,.txt";
const MAX_BYTES = 10 * 1024 * 1024;

interface Ctx {
  meta: DriveMeta | null;
  refreshMeta: () => void;
  version: number;
  bump: () => void;
  uploads: UploadItem[];
  upload: (files: File[], folderId: string | null) => void;
  clearUploads: () => void;
  pickFiles: (folderId: string | null) => void;
  /** upload a new version of an existing file */
  pickVersion: (documentId: string, name: string) => void;
  /** "Create with AI" dialog */
  createDialog: { open: boolean; sourceIds: string[]; folderId: string | null };
  openCreate: (opts?: { sourceIds?: string[]; folderId?: string | null }) => void;
  closeCreate: () => void;
  trackGeneration: (artifactId: string, title: string) => void;
}

const DriveCtx = createContext<Ctx | null>(null);
export const useDrive = () => {
  const c = useContext(DriveCtx);
  if (!c) throw new Error("useDrive must be used inside DriveProvider");
  return c;
};

function uploadOne(file: File, folderId: string | null, onProgress: (p: number) => void): Promise<{ documentId: string }> {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.set("file", file);
    if (folderId) fd.set("folderId", folderId);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/documents/ingest");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data: { documentId?: string; error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 401) window.location.href = "/login";
      if (xhr.status >= 200 && xhr.status < 300 && data.documentId) resolve({ documentId: data.documentId });
      else reject(new Error(data.error ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Network error"));
    xhr.send(fd);
  });
}

export function DriveProvider({ children }: { children: React.ReactNode }) {
  const [meta, setMeta] = useState<DriveMeta | null>(null);
  const [version, setVersion] = useState(0);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const queue = useRef<{ item: UploadItem; file: File; folderId: string | null }[]>([]);
  const active = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const targetFolder = useRef<string | null>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const versionTarget = useRef<{ id: string; name: string } | null>(null);
  const [createDialog, setCreateDialog] = useState<{ open: boolean; sourceIds: string[]; folderId: string | null }>({ open: false, sourceIds: [], folderId: null });
  const openCreate = useCallback((opts?: { sourceIds?: string[]; folderId?: string | null }) => setCreateDialog({ open: true, sourceIds: opts?.sourceIds ?? [], folderId: opts?.folderId ?? null }), []);
  const closeCreate = useCallback(() => setCreateDialog((d) => ({ ...d, open: false })), []);
  const trackGeneration = useCallback((artifactId: string, title: string) => {
    const item: UploadItem = { key: `gen-${artifactId}`, name: /\.(md|pptx|png)$/.test(title) ? title : `${title}.md`, size: 0, progress: 1, status: "generating", kind: "generation", artifactId };
    setUploads((u) => [item, ...u].slice(0, 50));
  }, []);

  const refreshMeta = useCallback(() => {
    api<DriveMeta>("/api/drive/meta")
      .then(setMeta)
      .catch(() => {});
  }, []);
  const bump = useCallback(() => {
    setVersion((v) => v + 1);
    refreshMeta();
  }, [refreshMeta]);
  useEffect(() => refreshMeta(), [refreshMeta]);

  const patch = useCallback((key: string, p: Partial<UploadItem>) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, ...p } : x))), []);

  const pumpRef = useRef<() => void>(() => {});
  const pump = useCallback(() => {
    while (active.current < 2 && queue.current.length) {
      const job = queue.current.shift()!;
      active.current++;
      patch(job.item.key, { status: "uploading" });
      uploadOne(job.file, job.folderId, (p) => patch(job.item.key, { progress: p }))
        .then(({ documentId }) => {
          patch(job.item.key, { status: "indexing", progress: 1, documentId });
          bump();
        })
        .catch((e) => patch(job.item.key, { status: "failed", error: (e as Error).message }))
        .finally(() => {
          active.current--;
          pumpRef.current();
        });
    }
  }, [patch, bump]);
  useEffect(() => {
    pumpRef.current = pump;
  }, [pump]);

  const upload = useCallback(
    (files: File[], folderId: string | null) => {
      const items: UploadItem[] = [];
      for (const f of files) {
        const ext = (f.name.split(".").pop() ?? "").toLowerCase();
        const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const item: UploadItem = { key, name: f.name, size: f.size, progress: 0, status: "queued" };
        if (!ACCEPT.includes(ext)) Object.assign(item, { status: "failed", error: "Unsupported type — use PDF, DOCX, Markdown or TXT" });
        else if (f.size > MAX_BYTES) Object.assign(item, { status: "failed", error: "Larger than the 10 MB limit" });
        else queue.current.push({ item, file: f, folderId });
        items.push(item);
      }
      setUploads((u) => [...items, ...u].slice(0, 50));
      pump();
    },
    [pump],
  );

  // poll indexing status for files that are being processed by Gemini
  useEffect(() => {
    const pending = uploads.filter((u) => u.status === "indexing" && u.documentId);
    if (!pending.length) return;
    const t = setInterval(async () => {
      try {
        const r = await api<{ files: { id: string; index_status: string; index_error: string | null; facts: number; index_method: string }[] }>(
          `/api/drive/status?ids=${pending.map((p) => p.documentId).join(",")}`,
        );
        let changed = false;
        setUploads((u) =>
          u.map((x) => {
            const f = r.files.find((y) => y.id === x.documentId);
            if (!f || x.status !== "indexing" || f.index_status === "indexing") return x;
            changed = true;
            return f.index_status === "failed"
              ? { ...x, status: "failed", error: f.index_error ?? "Indexing failed" }
              : { ...x, status: "done", facts: Number(f.facts), method: f.index_method };
          }),
        );
        if (changed) bump();
      } catch {}
    }, 2000);
    return () => clearInterval(t);
  }, [uploads, bump]);

  // poll AI generation jobs
  useEffect(() => {
    const gen = uploads.filter((u) => u.status === "generating" && u.artifactId);
    if (!gen.length) return;
    const t = setInterval(async () => {
      for (const g of gen) {
        try {
          const r = await api<{ artifact: { status: string; error: string | null; document_id: string | null } }>(`/api/artifacts/${g.artifactId}`);
          if (r.artifact.status === "generating") continue;
          setUploads((u) =>
            u.map((x) =>
              x.key !== g.key
                ? x
                : r.artifact.status === "failed"
                  ? { ...x, status: "failed", error: r.artifact.error ?? "Generation failed" }
                  : { ...x, status: "done", documentId: r.artifact.document_id ?? undefined },
            ),
          );
          bump();
        } catch {}
      }
    }, 2500);
    return () => clearInterval(t);
  }, [uploads, bump]);

  const pickVersion = useCallback((documentId: string, name: string) => {
    versionTarget.current = { id: documentId, name };
    versionInput.current?.click();
  }, []);

  const uploadVersion = useCallback(
    (file: File, target: { id: string; name: string }) => {
      const key = `ver-${Date.now()}`;
      const item: UploadItem = { key, name: `${target.name} — new version`, size: file.size, progress: 0, status: "uploading" };
      setUploads((u) => [item, ...u].slice(0, 50));
      const fd = new FormData();
      fd.set("file", file);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/drive/files/${target.id}/version`);
      xhr.upload.onprogress = (e) => e.lengthComputable && setUploads((u) => u.map((x) => (x.key === key ? { ...x, progress: e.loaded / e.total } : x)));
      xhr.onload = () => {
        let data: { error?: string; noop?: boolean; changeEvents?: unknown[]; autoRun?: { artifacts: string[] } | null } = {};
        try {
          data = JSON.parse(xhr.responseText);
        } catch {}
        setUploads((u) =>
          u.map((x) =>
            x.key !== key
              ? x
              : xhr.status >= 200 && xhr.status < 300
                ? {
                    ...x,
                    status: "done",
                    progress: 1,
                    documentId: target.id,
                    note: data.noop ? "No changes — same content" : data.autoRun ? `Updating ${data.autoRun.artifacts.length} AI file(s) that depend on it` : "New version saved",
                  }
                : { ...x, status: "failed", error: data.error ?? `Upload failed (${xhr.status})` },
          ),
        );
        bump();
      };
      xhr.onerror = () => setUploads((u) => u.map((x) => (x.key === key ? { ...x, status: "failed", error: "Network error" } : x)));
      xhr.send(fd);
    },
    [bump],
  );

  const pickFiles = useCallback((folderId: string | null) => {
    targetFolder.current = folderId;
    inputRef.current?.click();
  }, []);

  return (
    <DriveCtx.Provider value={{ meta, refreshMeta, version, bump, uploads, upload, clearUploads: () => setUploads((u) => u.filter((x) => ["uploading", "queued", "indexing", "generating"].includes(x.status))), pickFiles, pickVersion, createDialog, openCreate, closeCreate, trackGeneration }}>
      {children}
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT_ATTR}
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) upload([...e.target.files], targetFolder.current);
          e.target.value = "";
        }}
      />
      <input
        ref={versionInput}
        type="file"
        accept={ACCEPT_ATTR}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f && versionTarget.current) uploadVersion(f, versionTarget.current);
          e.target.value = "";
        }}
      />
    </DriveCtx.Provider>
  );
}
