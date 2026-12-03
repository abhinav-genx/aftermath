"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  FolderInput,
  FolderOpen,
  Info,
  LayoutGrid,
  List,
  Loader2,
  MoreVertical,
  Network,
  Pencil,
  RotateCcw,
  Sparkles,
  Star,
  StarOff,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "@/lib/client";
import { cn } from "@/lib/utils";
import { Confirm, Dialog, Menu, TextPrompt, type MenuItem } from "@/components/ui/overlay";
import { useDrive } from "@/components/drive/DriveProvider";
import { FileIcon, FolderIcon, fmtBytes, fmtModified } from "@/components/drive/icons";
import { useAppStatus } from "@/components/shell/Shell";
import { SlideView } from "@/components/deck/SlideView";
import { TagPeople } from "@/components/TagPeople";
import { ImageThumb } from "@/components/image/ImageViewer";
import { parseDeck } from "@/lib/artifacts/deck";

interface Folder {
  id: string;
  name: string;
  parent_id: string | null;
  starred: number;
  trashed_at: string | null;
  origin: string;
  created_at: string;
  updated_at: string;
  items: number;
}
interface DriveFile {
  id: string;
  title: string;
  file_name: string | null;
  file_format: string;
  file_size: number;
  starred: number;
  trashed_at: string | null;
  folder_id: string | null;
  folder_name: string | null;
  origin: string;
  index_method: string;
  index_status: string;
  index_error: string | null;
  current_version: number;
  authoritative: number;
  created_at: string;
  updated_at: string;
  last_opened_at: string | null;
  facts: number;
  dependencies: number;
  pending: number;
  has_original: number;
  owner_id: string | null;
  owner_name: string | null;
  tags: number;
  artifact_kind: string | null;
  artifact_id: string | null;
  artifact_status: string | null;
  artifact_policy: string | null;
  preview: string;
}
interface Listing {
  view: string;
  folder: Folder | null;
  breadcrumb: { id: string; name: string }[];
  folders: Folder[];
  files: DriveFile[];
}

type Sel = { kind: "folder"; item: Folder } | { kind: "file"; item: DriveFile } | null;

const VIEW_TITLE: Record<string, string> = { my: "My Files", recent: "Recent", starred: "Starred", trash: "Trash", search: "Search results" };

export default function DrivePage() {
  return (
    <Suspense fallback={<div className="flex justify-center py-24"><Loader2 className="h-5 w-5 animate-spin text-muted" /></div>}>
      <Drive />
    </Suspense>
  );
}

function fileName(f: DriveFile) {
  return f.file_name ?? `${f.title}.${f.file_format === "txt" ? "txt" : "md"}`;
}

function StatusChip({ f }: { f: DriveFile }) {
  if (f.index_status === "indexing")
    return (
      <span className="inline-flex items-center gap-1 text-[12px] text-muted">
        <Loader2 className="h-3 w-3 animate-spin" /> Indexing…
      </span>
    );
  if (f.index_status === "failed") return <span className="text-[12px] text-red" title={f.index_error ?? ""}>Indexing failed</span>;
  if (f.pending > 0) return <span className="text-[12px] font-medium text-amber">Update proposed</span>;
  if (f.origin === "generated")
    return f.artifact_status === "outdated" ? (
      <span className="text-[12px] font-medium text-amber" title="Frozen report: its sources changed">Outdated · frozen</span>
    ) : (
      <span className="inline-flex items-center gap-1 text-[12px] text-muted" title={`AI-generated · policy: ${f.artifact_policy ?? "review"}`}>
        <Sparkles className="h-3 w-3" /> In sync
      </span>
    );
  return (
    <span className="text-[12px] text-muted" title={f.index_method === "heuristic" ? "Indexed without Gemini (numeric values only)" : "Indexed with Gemini"}>
      {f.facts} facts{f.dependencies ? ` · ${f.dependencies} links` : ""}
    </span>
  );
}

function Drive() {
  const router = useRouter();
  const params = useSearchParams();
  const view = (params.get("view") ?? "my") as "my" | "recent" | "starred" | "trash" | "search";
  const folderId = view === "my" ? params.get("folder") : null;
  const q = params.get("q") ?? "";
  const { version, bump, upload, pickFiles, pickVersion, openCreate } = useDrive();
  const { user } = useAppStatus();
  const { status } = useAppStatus();
  const [data, setData] = useState<Listing | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [sel, setSel] = useState<Sel>(null);
  const [details, setDetails] = useState(false);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; target: Sel } | null>(null);
  const [rename, setRename] = useState<Sel>(null);
  const [move, setMove] = useState<Sel>(null);
  const [forever, setForever] = useState<Sel>(null);
  const [emptyTrash, setEmptyTrash] = useState(false);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem("am.layout");
    if (saved === "list" || saved === "grid") setLayout(saved);
  }, []);

  const url = `/api/drive?view=${view}${folderId ? `&folder=${folderId}` : ""}${view === "search" ? `&q=${encodeURIComponent(q)}` : ""}`;
  const load = useCallback(async () => {
    try {
      setData(await api<Listing>(url));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [url]);
  useEffect(() => {
    void load();
  }, [load, version]);
  useEffect(() => setSel(null), [url]);
  // keep polling while Gemini is indexing something in view
  useEffect(() => {
    if (!data?.files.some((f) => f.index_status === "indexing")) return;
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  }, [data, load]);

  const open = (s: Sel) => {
    if (!s) return;
    if (s.kind === "folder") {
      if (view === "trash") return;
      router.push(`/?folder=${s.item.id}`);
    } else router.push(`/documents/${s.item.id}`);
  };

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      bump();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const patchTarget = (s: Sel, body: Record<string, unknown>) =>
    act(() => api(s!.kind === "folder" ? `/api/drive/folders/${s!.item.id}` : `/api/drive/files/${s!.item.id}`, { method: "PATCH", body }));

  const menuItems = (s: Sel): MenuItem[] => {
    if (!s) return [];
    const starred = !!s.item.starred;
    if (view === "trash")
      return [
        { label: "Restore", icon: <RotateCcw className="h-4 w-4" />, onSelect: () => patchTarget(s, { trashed: false }) },
        { label: "Delete forever", icon: <Trash2 className="h-4 w-4" />, danger: true, onSelect: () => setForever(s) },
      ];
    return [
      { label: "Open", icon: s.kind === "folder" ? <FolderOpen className="h-4 w-4" /> : <ExternalLink className="h-4 w-4" />, onSelect: () => open(s) },
      ...(s.kind === "file" ? [{ label: "Download", icon: <Download className="h-4 w-4" />, onSelect: () => (window.location.href = `/api/drive/files/${s.item.id}/download`) }] : []),
      ...(s.kind === "file" && s.item.origin !== "generated"
        ? [{ label: "Upload new version", icon: <Upload className="h-4 w-4" />, onSelect: () => pickVersion(s.item.id, fileName(s.item)) }]
        : []),
      { divider: true, label: "" },
      { label: "Rename", icon: <Pencil className="h-4 w-4" />, onSelect: () => setRename(s) },
      { label: "Move", icon: <FolderInput className="h-4 w-4" />, onSelect: () => setMove(s) },
      { label: starred ? "Remove from Starred" : "Add to Starred", icon: starred ? <StarOff className="h-4 w-4" /> : <Star className="h-4 w-4" />, onSelect: () => patchTarget(s, { starred: !starred }) },
      ...(s.kind === "file"
        ? [
            { label: "Create report from this file", icon: <Sparkles className="h-4 w-4" />, onSelect: () => openCreate({ sourceIds: [s.item.id], folderId: s.item.folder_id }) },
            { label: "View knowledge graph", icon: <Network className="h-4 w-4" />, onSelect: () => router.push(`/documents/${s.item.id}?tab=facts`) },
          ]
        : []),
      { label: "File information", icon: <Info className="h-4 w-4" />, onSelect: () => { setSel(s); setDetails(true); } },
      { divider: true, label: "" },
      { label: "Move to trash", icon: <Trash2 className="h-4 w-4" />, onSelect: () => patchTarget(s, { trashed: true }) },
    ];
  };

  const onContext = (e: React.MouseEvent, s: Sel) => {
    e.preventDefault();
    setSel(s);
    setMenu({ at: { x: e.clientX, y: e.clientY }, target: s });
  };
  const onKebab = (e: React.MouseEvent, s: Sel) => {
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setSel(s);
    setMenu({ at: { x: r.left, y: r.bottom + 4 }, target: s });
  };

  const canDrop = view === "my";
  const title = view === "search" ? `Results for “${q}”` : VIEW_TITLE[view];
  const empty = data && !data.folders.length && !data.files.length;

  return (
    <div
      className="relative min-h-[calc(100vh-120px)]"
      onDragOver={(e) => {
        if (!canDrop || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target || !(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!canDrop) return;
        e.preventDefault();
        setDragging(false);
        const files = [...e.dataTransfer.files];
        if (files.length) upload(files, folderId);
      }}
      onClick={() => setSel(null)}
    >
      {/* header */}
      <div className="flex items-center justify-between gap-4 pb-3">
        <div className="flex min-w-0 items-center gap-1 text-[22px] text-text">
          {view === "my" && data?.breadcrumb.length ? (
            <>
              <Link href="/" className="rounded-full px-3 py-1 hover:bg-raised">
                My Files
              </Link>
              {data.breadcrumb.map((b, i) => (
                <span key={b.id} className="flex min-w-0 items-center gap-1">
                  <ChevronRight className="h-5 w-5 shrink-0 text-muted" />
                  {i === data.breadcrumb.length - 1 ? (
                    <button
                      onClick={(e) => data.folder && onKebab(e, { kind: "folder", item: data.folder })}
                      className="cursor-pointer truncate rounded-full px-3 py-1 hover:bg-raised"
                    >
                      {b.name} ▾
                    </button>
                  ) : (
                    <Link href={`/?folder=${b.id}`} className="truncate rounded-full px-3 py-1 hover:bg-raised">
                      {b.name}
                    </Link>
                  )}
                </span>
              ))}
            </>
          ) : (
            <h1 className="px-3 py-1">{title}</h1>
          )}
        </div>
        <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
          <div className="flex overflow-hidden rounded-full border border-line-2">
            {(["list", "grid"] as const).map((l) => (
              <button
                key={l}
                onClick={() => {
                  setLayout(l);
                  localStorage.setItem("am.layout", l);
                }}
                className={cn("flex h-8 w-12 cursor-pointer items-center justify-center", layout === l ? "bg-text text-white" : "text-text hover:bg-raised")}
                aria-label={l === "list" ? "List layout" : "Grid layout"}
              >
                {l === "list" ? <List className="h-4 w-4" /> : <LayoutGrid className="h-4 w-4" />}
              </button>
            ))}
          </div>
          <button
            onClick={() => setDetails(!details)}
            className={cn("flex h-8 w-8 cursor-pointer items-center justify-center rounded-full", details ? "bg-text text-white" : "text-text hover:bg-raised")}
            aria-label="View details"
            title="View details"
          >
            <Info className="h-[18px] w-[18px]" />
          </button>
        </div>
      </div>

      {view === "trash" && !empty && data && (
        <div className="mb-4 flex items-center justify-between rounded-lg bg-raised px-4 py-2.5 text-[13px] text-muted">
          Items in trash are excluded from knowledge and impact analysis. Delete them forever to free storage.
          <button onClick={(e) => { e.stopPropagation(); setEmptyTrash(true); }} className="cursor-pointer rounded-full px-3 py-1 font-medium text-text hover:bg-line">
            Empty trash
          </button>
        </div>
      )}
      {err && <div className="mb-4 rounded-lg border border-red/25 bg-red/[0.05] px-4 py-2.5 text-[13px] text-red">{err}</div>}
      {status && !status.gemini.configured && view === "my" && (
        <div className="mb-4 rounded-lg border border-amber/30 bg-amber/[0.05] px-4 py-2.5 text-[13px] text-amber">
          Gemini is not configured: uploads are stored and indexed with a numeric heuristic only.
        </div>
      )}

      <div className="flex gap-5">
        <div className="min-w-0 flex-1">
          {!data ? (
            <div className="flex justify-center py-24">
              <Loader2 className="h-5 w-5 animate-spin text-muted" />
            </div>
          ) : empty ? (
            <EmptyState
              view={view}
              q={q}
              inFolder={!!folderId}
              onUpload={() => pickFiles(folderId)}
            />
          ) : (
            <>
              {data.folders.length > 0 && (
                <section className="mb-6">
                  <h2 className="mb-3 px-1 text-[14px] font-medium text-text">Folders</h2>
                  <div className={cn(layout === "grid" ? "grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3" : "flex flex-col")}>
                    {data.folders.map((f) => {
                      const s: Sel = { kind: "folder", item: f };
                      const selected = sel?.kind === "folder" && sel.item.id === f.id;
                      return layout === "grid" ? (
                        <div
                          key={f.id}
                          onClick={(e) => { e.stopPropagation(); setSel(s); }}
                          onDoubleClick={() => open(s)}
                          onContextMenu={(e) => onContext(e, s)}
                          className={cn(
                            "group flex h-12 cursor-default select-none items-center gap-3 rounded-xl px-3.5 transition-colors",
                            selected ? "bg-text text-white" : "bg-raised hover:bg-line",
                          )}
                        >
                          <FolderIcon sample={f.origin === "sample"} size={22} className={selected ? "invert" : ""} />
                          <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{f.name}</span>
                          {!!f.starred && <Star className="h-3.5 w-3.5 fill-current" />}
                          <button onClick={(e) => onKebab(e, s)} className={cn("cursor-pointer rounded-full p-1", selected ? "hover:bg-white/15" : "opacity-0 hover:bg-line-2 group-hover:opacity-100")} aria-label="More actions">
                            <MoreVertical className="h-4 w-4" />
                          </button>
                        </div>
                      ) : (
                        <Row
                          key={f.id}
                          selected={selected}
                          onClick={(e) => { e.stopPropagation(); setSel(s); }}
                          onDoubleClick={() => open(s)}
                          onContext={(e) => onContext(e, s)}
                          onKebab={(e) => onKebab(e, s)}
                          icon={<FolderIcon sample={f.origin === "sample"} size={20} />}
                          name={f.name}
                          starred={!!f.starred}
                          owner="me"
                          modified={f.updated_at}
                          size={`${f.items} item${f.items === 1 ? "" : "s"}`}
                          status={null}
                        />
                      );
                    })}
                  </div>
                </section>
              )}
              {data.files.length > 0 && (
                <section>
                  {layout === "grid" ? (
                    <>
                      <h2 className="mb-3 px-1 text-[14px] font-medium text-text">Files</h2>
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
                        {data.files.map((f) => {
                          const s: Sel = { kind: "file", item: f };
                          const selected = sel?.kind === "file" && sel.item.id === f.id;
                          return (
                            <div
                              key={f.id}
                              onClick={(e) => { e.stopPropagation(); setSel(s); }}
                              onDoubleClick={() => open(s)}
                              onContextMenu={(e) => onContext(e, s)}
                              className={cn(
                                "group flex cursor-default select-none flex-col overflow-hidden rounded-xl p-2 transition-colors",
                                selected ? "bg-text text-white" : "bg-raised hover:bg-line",
                              )}
                            >
                              <div className="flex items-center gap-2.5 px-1.5 pb-2 pt-1">
                                <FileIcon format={f.file_format} size={20} />
                                <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{fileName(f)}</span>
                                {f.origin === "generated" && <Sparkles className="h-3.5 w-3.5 shrink-0" aria-label="AI-generated" />}
                                <button onClick={(e) => onKebab(e, s)} className={cn("cursor-pointer rounded-full p-1", selected ? "hover:bg-white/15" : "hover:bg-line-2")} aria-label="More actions">
                                  <MoreVertical className="h-4 w-4" />
                                </button>
                              </div>
                              <div className="relative h-[150px] overflow-hidden rounded-lg bg-panel px-3 py-2.5">
                                {f.file_format === "pptx" ? (
                                  <DeckThumb preview={f.preview} />
                                ) : f.file_format === "png" && f.origin === "generated" ? (
                                  <ImageThumb id={f.id} version={f.current_version} />
                                ) : (
                                  <>
                                    <pre className="whitespace-pre-wrap break-words font-sans text-[8.5px] leading-[1.45] text-[#3f3f46]">{f.preview}</pre>
                                    <div className="absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-panel to-transparent" />
                                  </>
                                )}
                                {f.index_status === "indexing" && (
                                  <div className="absolute inset-0 flex items-center justify-center bg-panel/70">
                                    <span className="flex items-center gap-1.5 rounded-full bg-text px-3 py-1 text-[11.5px] text-white">
                                      <Sparkles className="h-3 w-3" /> Indexing with Gemini
                                    </span>
                                  </div>
                                )}
                              </div>
                              <div className={cn("flex items-center justify-between px-1.5 pb-0.5 pt-2", selected && "[&_*]:!text-white/80")}>
                                <StatusChip f={f} />
                                <span className="flex items-center gap-1 text-[11.5px] text-muted">
                                  {!!f.starred && <Star className="h-3 w-3 fill-current" />}
                                  {fmtModified(f.updated_at)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div>
                      <div className="grid grid-cols-[minmax(0,1fr)_110px_40px] xl:grid-cols-[minmax(0,1fr)_110px_130px_100px_170px_40px] items-center border-b border-line px-3 pb-2 text-[12.5px] font-medium text-text">
                        <span>Name</span>
                        <span className="hidden xl:block">Owner</span>
                        <span>{view === "trash" ? "Date trashed" : "Last modified"}</span>
                        <span className="hidden xl:block">File size</span>
                        <span className="hidden xl:block">AfterMath</span>
                        <span />
                      </div>
                      {data.files.map((f) => {
                        const s: Sel = { kind: "file", item: f };
                        return (
                          <Row
                            key={f.id}
                            selected={sel?.kind === "file" && sel.item.id === f.id}
                            onClick={(e) => { e.stopPropagation(); setSel(s); }}
                            onDoubleClick={() => open(s)}
                            onContext={(e) => onContext(e, s)}
                            onKebab={(e) => onKebab(e, s)}
                            icon={<FileIcon format={f.file_format} size={20} />}
                            name={fileName(f)}
                            sub={view !== "my" && f.folder_name ? f.folder_name : undefined}
                            starred={!!f.starred}
                            owner={!f.owner_id || f.owner_id === user?.id ? "me" : (f.owner_name ?? "former member")}
                            modified={view === "trash" ? f.trashed_at : f.updated_at}
                            size={fmtBytes(f.file_size)}
                            status={<StatusChip f={f} />}
                          />
                        );
                      })}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
        {details && <DetailsPane sel={sel} view={view} folderName={data?.folder?.name ?? (view === "my" ? "My Files" : VIEW_TITLE[view])} onClose={() => setDetails(false)} />}
      </div>

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-[70] flex items-end justify-center bg-text/5 pb-16 ring-4 ring-inset ring-text/60">
          <div className="flex items-center gap-3 rounded-full bg-text px-6 py-3 text-[14px] text-white shadow-lg">
            <Upload className="h-5 w-5" /> Drop files to upload them to <b>{data?.folder?.name ?? "My Files"}</b>
          </div>
        </div>
      )}

      <Menu at={menu?.at ?? null} items={menuItems(menu?.target ?? null)} onClose={() => setMenu(null)} />
      <TextPrompt
        open={!!rename}
        title="Rename"
        initial={rename ? (rename.kind === "folder" ? rename.item.name : fileName(rename.item)) : ""}
        confirmLabel="OK"
        selectBase={rename?.kind === "file"}
        onClose={() => setRename(null)}
        onSubmit={async (name) => {
          if (!rename) return;
          await api(rename.kind === "folder" ? `/api/drive/folders/${rename.item.id}` : `/api/drive/files/${rename.item.id}`, { method: "PATCH", body: { name } });
          bump();
        }}
      />
      <MoveDialog target={move} onClose={() => setMove(null)} onMoved={bump} />
      <Confirm
        open={!!forever}
        title="Delete forever?"
        body={
          <>
            “{forever ? (forever.kind === "folder" ? forever.item.name : fileName(forever.item)) : ""}” will be deleted forever{forever?.kind === "folder" ? ", including everything inside it" : ""}, together with
            its extracted knowledge and version history. You can’t undo this action.
          </>
        }
        confirmLabel="Delete forever"
        danger
        onClose={() => setForever(null)}
        onConfirm={() => act(() => api(forever!.kind === "folder" ? `/api/drive/folders/${forever!.item.id}` : `/api/drive/files/${forever!.item.id}`, { method: "DELETE" }))}
      />
      <Confirm
        open={emptyTrash}
        title="Delete forever?"
        body="All items in the trash will be deleted forever, together with their extracted knowledge and version history. You can’t undo this action."
        confirmLabel="Delete forever"
        danger
        onClose={() => setEmptyTrash(false)}
        onConfirm={() => act(() => api("/api/drive/trash", { method: "DELETE" }))}
      />
    </div>
  );
}

function DeckThumb({ preview }: { preview: string }) {
  const deck = useMemo(() => parseDeck(preview), [preview]);
  const first = deck.slides[0];
  if (!first) return <div className="flex h-full items-center justify-center text-[12px] text-muted">{deck.title || "Slide deck"}</div>;
  return (
    <div className="flex h-full items-center">
      <div className="w-full overflow-hidden rounded border border-line">
        <SlideView slide={first} deckTitle={deck.title} n={1} total={1} />
      </div>
    </div>
  );
}

function Row({
  selected,
  onClick,
  onDoubleClick,
  onContext,
  onKebab,
  icon,
  name,
  sub,
  starred,
  owner,
  modified,
  size,
  status,
}: {
  selected: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onContext: (e: React.MouseEvent) => void;
  onKebab: (e: React.MouseEvent) => void;
  icon: React.ReactNode;
  name: string;
  sub?: string;
  starred: boolean;
  owner: string;
  modified: string | null;
  size: string;
  status: React.ReactNode;
}) {
  return (
    <div
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContext}
      className={cn(
        "group grid h-12 cursor-default select-none grid-cols-[minmax(0,1fr)_110px_40px] xl:grid-cols-[minmax(0,1fr)_110px_130px_100px_170px_40px] items-center border-b border-line px-3 text-[13.5px]",
        selected ? "bg-raised" : "hover:bg-panel-2",
      )}
    >
      <span className="flex min-w-0 items-center gap-3">
        {icon}
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 truncate text-text">
            {name}
            {starred && <Star className="h-3.5 w-3.5 shrink-0 fill-current text-muted" />}
          </span>
          {sub && <span className="block truncate text-[11.5px] text-muted">in {sub}</span>}
        </span>
      </span>
      <span className="hidden items-center gap-2 text-muted xl:flex">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-text text-[10px] font-semibold text-white">{owner === "me" ? "me" : owner.slice(0, 1).toUpperCase()}</span>
        <span className="truncate">{owner}</span>
      </span>
      <span className="text-muted">{fmtModified(modified)}</span>
      <span className="hidden text-muted xl:block">{size}</span>
      <span className="hidden xl:block">{status}</span>
      <button onClick={onKebab} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full opacity-0 hover:bg-line group-hover:opacity-100" aria-label="More actions">
        <MoreVertical className="h-4 w-4" />
      </button>
    </div>
  );
}

function EmptyState({
  view,
  q,
  inFolder,
  onUpload,
}: {
  view: string;
  q: string;
  inFolder: boolean;
  onUpload: () => void;
}) {
  const copy: Record<string, [string, string]> = {
    recent: ["No recent files", "Files you upload or open will show up here."],
    starred: ["No starred files", "Add stars to things that you want to easily find later."],
    trash: ["Trash is empty", "Items moved to the trash can be restored or deleted forever."],
    search: ["No results", `Nothing in AfterMath matches “${q}”.`],
  };
  if (view !== "my") {
    const [t, d] = copy[view] ?? ["Nothing here", ""];
    return (
      <div className="flex flex-col items-center py-24 text-center">
        <div className="flex h-24 w-24 items-center justify-center rounded-full bg-raised">
          {view === "trash" ? <Trash2 className="h-9 w-9 text-faint" /> : view === "starred" ? <Star className="h-9 w-9 text-faint" /> : <FileText className="h-9 w-9 text-faint" />}
        </div>
        <div className="mt-5 text-[18px] text-text">{t}</div>
        <div className="mt-1.5 text-[13.5px] text-muted">{d}</div>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center py-20 text-center" onClick={(e) => e.stopPropagation()}>
      <div className="flex h-28 w-28 items-center justify-center rounded-full bg-raised">
        <Upload className="h-10 w-10 text-faint" />
      </div>
      <div className="mt-6 text-[20px] text-text">{inFolder ? "This folder is empty" : "Welcome to AfterMath"}</div>
      <div className="mt-2 max-w-md text-[13.5px] leading-relaxed text-muted">
        Drop files here or use the <b className="text-text">New</b> button. AfterMath stores each file, extracts its facts with Google Gemini, and keeps track of what depends on
        what, so a change in one file can update all the others.
      </div>
      <div className="mt-6 flex items-center gap-2">
        <button onClick={onUpload} className="flex h-10 cursor-pointer items-center gap-2 rounded-full bg-text px-5 text-[13.5px] font-medium text-white hover:bg-[#27272a]">
          <Upload className="h-4 w-4" /> Upload files
        </button>
      </div>
      <div className="mt-3 text-[11.5px] text-faint">PDF, Word (.docx), Markdown and text files · up to 10 MB each</div>
    </div>
  );
}

function DetailsPane({ sel, view, folderName, onClose }: { sel: Sel; view: string; folderName: string; onClose: () => void }) {
  const { user } = useAppStatus();
  return (
    <aside className="sticky top-0 h-fit w-[320px] shrink-0 rounded-2xl border border-line bg-panel p-5" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          {sel ? sel.kind === "folder" ? <FolderIcon size={22} /> : <FileIcon format={sel.item.file_format} size={22} /> : <FolderIcon size={22} />}
          <span className="truncate text-[15px] text-text">{sel ? (sel.kind === "folder" ? sel.item.name : fileName(sel.item)) : folderName}</span>
        </div>
        <button onClick={onClose} className="cursor-pointer rounded-full p-1 text-muted hover:bg-raised" aria-label="Close details">
          <X className="h-4 w-4" />
        </button>
      </div>
      {!sel ? (
        <div className="mt-10 flex flex-col items-center text-center text-[13px] text-muted">
          <Info className="h-10 w-10 text-faint" />
          <p className="mt-3">Select a file or folder to see its details.</p>
        </div>
      ) : sel.kind === "folder" ? (
        <dl className="mt-5 space-y-3.5 text-[13px]">
          <Detail k="Type" v="Folder" />
          <Detail k="Items" v={String(sel.item.items)} />
          <Detail k="Owner" v="me" />
          <Detail k="Modified" v={new Date(sel.item.updated_at).toLocaleString()} />
          <Detail k="Created" v={new Date(sel.item.created_at).toLocaleString()} />
        </dl>
      ) : (
        <>
          <div className="mt-4 rounded-xl border border-line bg-panel-2 p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Knowledge</div>
            <div className="mt-2 grid grid-cols-3 gap-2 text-center">
              <Kpi v={sel.item.facts} l="facts" />
              <Kpi v={sel.item.dependencies} l="links" />
              <Kpi v={sel.item.current_version} l="versions" />
            </div>
            <div className="mt-3 text-[12px] text-muted">
              {sel.item.index_status === "indexing"
                ? "Gemini is extracting facts and relationships…"
                : sel.item.index_status === "failed"
                  ? `Indexing failed: ${sel.item.index_error ?? "unknown error"}`
                  : sel.item.origin === "generated"
                    ? `AI-generated ${sel.item.file_format === "pptx" ? "slide deck" : sel.item.file_format === "png" ? "image" : "report"}, kept in sync with its sources (policy: ${sel.item.artifact_policy ?? "review"}).`
                    : sel.item.index_method === "gemini"
                      ? "Indexed with Google Gemini."
                      : "Indexed with the numeric heuristic (Gemini offline)."}
            </div>
            {sel.item.pending > 0 && (
              <Link href="/runs" className="mt-2 flex items-center gap-1 text-[12px] font-medium text-amber hover:underline">
                Update proposed — review <ArrowRight className="h-3 w-3" />
              </Link>
            )}
          </div>
          <div className="mt-4">
            <div className="mb-1.5 text-[12px] text-muted">Tagged — notified when this file changes</div>
            <TagPeople documentId={sel.item.id} compact />
          </div>
          <dl className="mt-5 space-y-3.5 text-[13px]">
            <Detail k="Type" v={{ pdf: "PDF document", docx: "Word document", md: "Markdown document", txt: "Plain text", pptx: "Slide deck (PowerPoint)", png: "Image (PNG)" }[sel.item.file_format] ?? "Document"} />
            <Detail k="Size" v={fmtBytes(sel.item.file_size)} />
            <Detail k="Location" v={sel.item.folder_name ?? "My Files"} />
            <Detail k="Owner" v={!sel.item.owner_id || sel.item.owner_id === user?.id ? "me" : (sel.item.owner_name ?? "former member")} />
            {view === "trash" && sel.item.trashed_at && <Detail k="Trashed" v={new Date(sel.item.trashed_at).toLocaleString()} />}
            <Detail k="Modified" v={new Date(sel.item.updated_at).toLocaleString()} />
            {sel.item.last_opened_at && <Detail k="Opened by me" v={new Date(sel.item.last_opened_at).toLocaleString()} />}
            <Detail k="Created" v={new Date(sel.item.created_at).toLocaleString()} />
          </dl>
          {view !== "trash" && (
            <div className="mt-5 flex gap-2">
              <Link href={`/documents/${sel.item.id}`} className="flex h-9 flex-1 items-center justify-center rounded-full bg-text text-[13px] font-medium text-white hover:bg-[#27272a]">
                Open
              </Link>
              <a href={`/api/drive/files/${sel.item.id}/download`} className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full border border-line-2 text-[13px] font-medium text-text hover:bg-raised">
                <Download className="h-3.5 w-3.5" /> Download
              </a>
            </div>
          )}
        </>
      )}
    </aside>
  );
}

function Detail({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-[12px] text-muted">{k}</dt>
      <dd className="mt-0.5 break-words text-text">{v}</dd>
    </div>
  );
}

function Kpi({ v, l }: { v: number; l: string }) {
  return (
    <div>
      <div className="text-[18px] font-semibold tabular-nums text-text">{v}</div>
      <div className="text-[11px] text-muted">{l}</div>
    </div>
  );
}

function MoveDialog({ target, onClose, onMoved }: { target: Sel; onClose: () => void; onMoved: () => void }) {
  const { meta } = useDrive();
  const [dest, setDest] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setDest(null);
    setErr(null);
  }, [target]);
  const tree = useMemo(() => {
    const folders = meta?.folders ?? [];
    const exclude = new Set<string>();
    if (target?.kind === "folder") {
      exclude.add(target.item.id);
      for (let changed = true; changed; ) {
        changed = false;
        for (const f of folders) if (f.parent_id && exclude.has(f.parent_id) && !exclude.has(f.id)) (exclude.add(f.id), (changed = true));
      }
    }
    const out: { id: string; name: string; depth: number }[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const f of folders.filter((x) => x.parent_id === parent && !exclude.has(x.id))) {
        out.push({ id: f.id, name: f.name, depth });
        walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [meta, target]);
  if (!target) return null;
  const current = target.kind === "folder" ? target.item.parent_id : target.item.folder_id;
  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      title={`Move “${target.kind === "folder" ? target.item.name : fileName(target.item)}”`}
      width={460}
      footer={
        <>
          <button onClick={onClose} className="h-9 cursor-pointer rounded-md px-4 text-[13px] font-medium text-text hover:bg-raised">
            Cancel
          </button>
          <button
            disabled={busy || dest === current}
            onClick={async () => {
              setBusy(true);
              try {
                await api(target.kind === "folder" ? `/api/drive/folders/${target.item.id}` : `/api/drive/files/${target.item.id}`, {
                  method: "PATCH",
                  body: target.kind === "folder" ? { parentId: dest } : { folderId: dest },
                });
                onMoved();
                onClose();
              } catch (e) {
                setErr((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
            className="h-9 cursor-pointer rounded-md bg-text px-4 text-[13px] font-medium text-white hover:bg-[#27272a] disabled:opacity-40"
          >
            Move
          </button>
        </>
      }
    >
      <div className="text-[12.5px] text-muted">Current location: {current ? (meta?.folders.find((f) => f.id === current)?.name ?? "folder") : "My Files"}</div>
      <div className="mt-3 max-h-[300px] overflow-y-auto rounded-lg border border-line">
        {[{ id: null as string | null, name: "My Files", depth: -1 }, ...tree].map((f) => (
          <button
            key={f.id ?? "root"}
            onClick={() => setDest(f.id)}
            className={cn("flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left text-[13px]", dest === f.id ? "bg-text text-white" : "text-text hover:bg-raised")}
            style={{ paddingLeft: 12 + (f.depth + 1) * 18 }}
          >
            <FolderIcon size={18} className={dest === f.id ? "invert" : ""} /> {f.name}
            {f.id === current && <span className={cn("ml-auto text-[11px]", dest === f.id ? "text-white/70" : "text-faint")}>current</span>}
          </button>
        ))}
      </div>
      {err && <p className="mt-2 text-[12px] text-red">{err}</p>}
    </Dialog>
  );
}
