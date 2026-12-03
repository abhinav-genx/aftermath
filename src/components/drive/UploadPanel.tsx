"use client";
import Link from "next/link";
import { useState } from "react";
import { AlertCircle, Check, ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import { useDrive } from "./DriveProvider";
import { FileIcon } from "./icons";

function fmtFormat(name: string) {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  return ext === "pdf" ? "pdf" : ext === "docx" ? "docx" : ext === "pptx" ? "pptx" : ext === "txt" || ext === "text" ? "txt" : "md";
}

/** Bottom-right upload tray, like a cloud drive's. */
export function UploadPanel() {
  const { uploads, clearUploads } = useDrive();
  const [collapsed, setCollapsed] = useState(false);
  if (!uploads.length) return null;
  const busy = uploads.filter((u) => ["queued", "uploading", "indexing", "generating"].includes(u.status)).length;
  const generating = uploads.filter((u) => u.status === "generating").length;
  const failed = uploads.filter((u) => u.status === "failed").length;
  const title = busy
    ? generating === busy
      ? `Creating ${busy} document${busy > 1 ? "s" : ""} with Gemini`
      : `Uploading ${busy} item${busy > 1 ? "s" : ""}`
    : `${uploads.length - failed} upload${uploads.length - failed === 1 ? "" : "s"} complete${failed ? ` · ${failed} failed` : ""}`;
  return (
    <div className="fixed bottom-4 right-4 z-[80] w-[360px] overflow-hidden rounded-xl border border-line bg-panel shadow-[0_16px_48px_rgba(0,0,0,0.16)]">
      <div className="flex items-center justify-between bg-text px-4 py-3 text-white">
        <span className="text-[13.5px] font-medium">{title}</span>
        <span className="flex items-center gap-1">
          <button onClick={() => setCollapsed(!collapsed)} className="cursor-pointer rounded p-1 hover:bg-white/15" aria-label={collapsed ? "Expand" : "Collapse"}>
            {collapsed ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
          {!busy && (
            <button onClick={clearUploads} className="cursor-pointer rounded p-1 hover:bg-white/15" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          )}
        </span>
      </div>
      {!collapsed && (
        <div className="max-h-[300px] divide-y divide-line overflow-y-auto">
          {uploads.map((u) => (
            <div key={u.key} className="flex items-center gap-3 px-4 py-2.5">
              <FileIcon format={fmtFormat(u.name)} size={22} />
              <div className="min-w-0 flex-1">
                {u.documentId && u.status === "done" ? (
                  <Link href={`/documents/${u.documentId}`} className="block truncate text-[13px] text-text hover:underline">
                    {u.name}
                  </Link>
                ) : (
                  <div className="truncate text-[13px] text-text">{u.name}</div>
                )}
                <div className="mt-0.5 truncate text-[11.5px] text-muted">
                  {u.status === "queued" && "Waiting…"}
                  {u.status === "uploading" && `Uploading · ${Math.round(u.progress * 100)}%`}
                  {u.status === "indexing" && "Indexing with Gemini…"}
                  {u.status === "generating" && "Writing with Gemini…"}
                  {u.status === "done" && u.note && u.note}
                  {u.status === "done" && !u.note && (u.kind === "generation" ? "Created · kept in sync with its sources" : `Indexed · ${u.facts ?? 0} facts${u.method === "heuristic" ? " (heuristic)" : ""}`)}
                  {u.status === "failed" && <span className="text-red">{u.error}</span>}
                </div>
                {u.status === "uploading" && (
                  <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-raised">
                    <div className="h-full bg-text transition-[width]" style={{ width: `${Math.max(4, u.progress * 100)}%` }} />
                  </div>
                )}
              </div>
              <span className="shrink-0">
                {(u.status === "uploading" || u.status === "indexing" || u.status === "queued" || u.status === "generating") && <Loader2 className="h-4 w-4 animate-spin text-muted" />}
                {u.status === "done" && (
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-green text-white">
                    <Check className="h-3 w-3" />
                  </span>
                )}
                {u.status === "failed" && <AlertCircle className="h-4 w-4 text-red" />}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
