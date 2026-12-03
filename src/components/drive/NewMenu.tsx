"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { FilePlus2, FolderPlus, Plus, Sparkles, Upload } from "lucide-react";
import { api } from "@/lib/client";
import { Menu, TextPrompt } from "@/components/ui/overlay";
import { useDrive } from "./DriveProvider";

/** The prominent "New" button: new folder, file upload, new document — into the open folder. */
export function NewMenu() {
  const router = useRouter();
  const params = useSearchParams();
  const { pickFiles, bump, openCreate } = useDrive();
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<"folder" | "doc" | null>(null);
  // "New" targets the folder currently open in My Files (root otherwise)
  const folderId = (typeof window !== "undefined" && window.location.pathname === "/" && (params.get("view") ?? "my") === "my" && params.get("folder")) || null;

  return (
    <>
      <button
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setAt({ x: r.left, y: r.bottom + 6 });
        }}
        className="flex h-12 cursor-pointer items-center gap-3 rounded-2xl border border-line bg-panel pl-4 pr-6 text-[14px] font-medium text-text shadow-[0_1px_3px_rgba(0,0,0,0.12),0_4px_12px_rgba(0,0,0,0.06)] transition-shadow hover:shadow-[0_2px_6px_rgba(0,0,0,0.16),0_8px_20px_rgba(0,0,0,0.08)]"
      >
        <Plus className="h-5 w-5" /> New
      </button>
      <Menu
        at={at}
        onClose={() => setAt(null)}
        items={[
          { label: "New folder", icon: <FolderPlus className="h-4 w-4" />, onSelect: () => setDialog("folder") },
          { divider: true, label: "" },
          { label: "File upload", icon: <Upload className="h-4 w-4" />, onSelect: () => pickFiles(folderId) },
          { divider: true, label: "" },
          { label: "New document", icon: <FilePlus2 className="h-4 w-4" />, onSelect: () => setDialog("doc") },
          { label: "Create with AI…", icon: <Sparkles className="h-4 w-4" />, onSelect: () => openCreate({ folderId }) },
        ]}
      />
      <TextPrompt
        open={dialog === "folder"}
        title="New folder"
        initial="Untitled folder"
        confirmLabel="Create"
        onClose={() => setDialog(null)}
        onSubmit={async (name) => {
          await api("/api/drive/folders", { body: { name, parentId: folderId } });
          bump();
        }}
      />
      <TextPrompt
        open={dialog === "doc"}
        title="New document"
        label="Document name"
        initial="Untitled document"
        confirmLabel="Create"
        onClose={() => setDialog(null)}
        onSubmit={async (title) => {
          const r = await api<{ id: string }>("/api/drive/files", { body: { title, folderId } });
          bump();
          router.push(`/documents/${r.id}?edit=1`);
        }}
      />
    </>
  );
}
