"use client";
/**
 * Interactive knowledge graph (React Flow + dagre).
 *
 * Documents are group nodes that contain their knowledge nodes; edges are drawn
 * dependent → prerequisite (our storage convention), so arrows point at what a node relies on.
 * An impact overlay (from an agent run or a "what if" blast-radius query) colours affected
 * nodes by classification and can reveal them depth by depth.
 */
import "@xyflow/react/dist/style.css";
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import dagre from "@dagrejs/dagre";
import { ChevronDown, ChevronRight, Crosshair, FileText, Search, ShieldCheck, X, Zap } from "lucide-react";
import { api, useApi } from "@/lib/client";
import { cn, IMPACT_META, ORIGIN_META } from "@/lib/utils";
import { Badge, Button, Input, Spinner } from "@/components/ui";

export interface ImpactOverlay {
  roots: string[];
  entries: { nodeId: string; depth: number; classification: string }[];
}

interface GNode {
  id: string;
  type: string;
  key: string | null;
  label: string;
  content: string;
  value: { amount: number; kind: string; currency?: string | null; unit?: string | null; role: string; display?: string; formula?: unknown } | null;
  sourceDocumentId: string | null;
  sourceSectionId: string | null;
  confidence: number;
  status: string;
  verification: string;
  origin: string;
  evidence: string | null;
  version: number;
}
interface GEdge {
  id: string;
  from: string;
  to: string;
  type: string;
  confidence: number;
  status: "confirmed" | "candidate";
  origin: string;
  evidence: string | null;
}
interface GraphData {
  nodes: GNode[];
  edges: GEdge[];
  documents: { id: string; title: string; slug: string; authoritative: number; index_method: string; current_version: number }[];
}

const FILTER_TYPES = ["value", "fact", "decision", "requirement", "entity", "reference", "section"] as const;
const TYPE_COLOR: Record<string, string> = {
  value: "#0a0a0a",
  fact: "#52525b",
  decision: "#3f3f46",
  requirement: "#1d4ed8",
  entity: "#15803d",
  reference: "#b45309",
  section: "#8b8b94",
};
const NODE_W = 212;
const NODE_H = 46;
const GAP = 8;
const HEADER = 40;
const PAD = 10;
const GROUP_W = NODE_W + PAD * 2;
const COLLAPSED_H = 48;

// ───────────────────────── overlay context (styling without re-layout) ─────────────────────────
interface OverlayState {
  impact: Map<string, { depth: number; classification: string }> | null;
  roots: Set<string>;
  reveal: number;
  matches: Set<string> | null;
  selected: string | null;
  collapsed: Set<string>;
  toggle: (docId: string) => void;
}
const OverlayCtx = createContext<OverlayState>({
  impact: null,
  roots: new Set(),
  reveal: Infinity,
  matches: null,
  selected: null,
  collapsed: new Set(),
  toggle: () => {},
});

function useNodeLook(id: string) {
  const o = useContext(OverlayCtx);
  const inImpact = o.impact?.get(id);
  const isRoot = o.roots.has(id);
  const revealed = inImpact ? inImpact.depth <= o.reveal : false;
  let color: string | null = null;
  if (isRoot) color = "#0a0a0a";
  else if (inImpact && revealed) color = IMPACT_META[inImpact.classification]?.hex ?? null;
  const dimByImpact = !!o.impact && !isRoot && !inImpact;
  const dimBySearch = !!o.matches && !o.matches.has(id);
  return {
    color,
    isRoot,
    classification: inImpact && revealed ? inImpact.classification : null,
    pending: !!inImpact && !revealed,
    dim: dimByImpact || dimBySearch,
    match: !!o.matches?.has(id),
    selected: o.selected === id,
  };
}

// ───────────────────────── node components ─────────────────────────
type FactData = { node: GNode };
type DocData = { title: string; authoritative: boolean; count: number; indexMethod: string; collapsed: boolean; docId: string };

const FactNode = memo(function FactNode({ id, data }: NodeProps<Node<FactData>>) {
  const look = useNodeLook(id);
  const n = data.node;
  const display = n.value?.display ?? (n.value ? n.value.amount.toLocaleString("en-IN") : null);
  return (
    <div
      className={cn(
        "relative flex h-[46px] w-[212px] items-center gap-2 rounded-lg border bg-panel-2 px-2.5 transition-[opacity,border-color,box-shadow] duration-300",
        look.dim ? "opacity-25" : "opacity-100",
        look.selected ? "border-violet" : "border-line-2",
        look.isRoot && "shadow-[0_0_0_3px_rgba(10,10,10,0.35),0_0_24px_rgba(10,10,10,0.45)]",
        look.classification === "requires_update" && "pulse-amber",
        look.match && "ring-1 ring-cyan/70",
      )}
      style={look.color ? { borderColor: look.color, background: `color-mix(in oklab, ${look.color} 10%, var(--panel-2))` } : undefined}
    >
      <Handle type="target" position={Position.Right} className="!h-1.5 !w-1.5 !min-w-0 !border-0 !bg-line-2" />
      <Handle type="source" position={Position.Left} className="!h-1.5 !w-1.5 !min-w-0 !border-0 !bg-line-2" />
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: look.color ?? TYPE_COLOR[n.type] ?? "#52525b" }} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[11.5px] font-medium leading-tight text-text">{n.label}</div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] leading-none text-faint">
          <span>{n.type}</span>
          {n.value?.role && n.value.role !== "independent" && <span>· {n.value.role}</span>}
          {n.origin === "fixture" && <span className="text-faint/80">· fixture</span>}
          {n.origin === "gemini" && <span className="text-violet">· gemini</span>}
          {n.origin === "heuristic" && <span className="text-amber">· heuristic</span>}
        </div>
      </div>
      {display && <span className="mono shrink-0 rounded bg-raised px-1 py-0.5 text-[10px] text-muted">{display}</span>}
    </div>
  );
});

const DocNode = memo(function DocNode({ id, data }: NodeProps<Node<DocData>>) {
  const look = useNodeLook(id);
  const o = useContext(OverlayCtx);
  return (
    <div
      className={cn(
        "h-full w-full rounded-xl border bg-panel/70 transition-[opacity,border-color] duration-300",
        look.dim ? "opacity-30" : "opacity-100",
        look.selected ? "border-violet" : "border-line",
      )}
      style={look.color ? { borderColor: `color-mix(in oklab, ${look.color} 70%, transparent)` } : undefined}
    >
      <Handle type="target" position={Position.Right} className="!h-1.5 !w-1.5 !min-w-0 !border-0 !bg-transparent" />
      <Handle type="source" position={Position.Left} className="!h-1.5 !w-1.5 !min-w-0 !border-0 !bg-transparent" />
      <button
        className="flex w-full cursor-pointer items-center gap-1.5 px-2.5 py-2 text-left"
        onClick={(e) => {
          e.stopPropagation();
          o.toggle(data.docId);
        }}
        title={data.collapsed ? "Expand document" : "Collapse document"}
      >
        {data.collapsed ? <ChevronRight className="h-3.5 w-3.5 text-faint" /> : <ChevronDown className="h-3.5 w-3.5 text-faint" />}
        <FileText className="h-3.5 w-3.5 shrink-0" style={{ color: look.color ?? "#8b8b94" }} />
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-text">{data.title}</span>
        {data.authoritative && (
          <span title="Authoritative source of truth">
            <ShieldCheck className="h-3.5 w-3.5 text-green" />
          </span>
        )}
        <span className="mono text-[10px] text-faint">{data.count}</span>
      </button>
    </div>
  );
});

const nodeTypes = { fact: FactNode, doc: DocNode };

// ───────────────────────── layout ─────────────────────────
function buildLayout(data: GraphData, visibleTypes: Set<string>, collapsed: Set<string>) {
  const docIds = new Set(data.documents.map((d) => d.id));
  const members = new Map<string, GNode[]>();
  for (const d of data.documents) members.set(d.id, []);
  const shown = new Map<string, string>(); // node id -> rendered id (itself or its group)
  for (const n of data.nodes) {
    if (n.type === "document") {
      shown.set(n.id, n.id);
      continue;
    }
    if (!n.sourceDocumentId || !docIds.has(n.sourceDocumentId)) continue;
    if (!visibleTypes.has(n.type)) continue;
    if (collapsed.has(n.sourceDocumentId)) {
      shown.set(n.id, n.sourceDocumentId);
      continue;
    }
    members.get(n.sourceDocumentId)!.push(n);
    shown.set(n.id, n.id);
  }
  // order members: sections first by appearance, facts grouped by their section
  for (const [docId, list] of members) {
    const secOrder = new Map(list.filter((n) => n.type === "section").map((s, i) => [s.id, i]));
    list.sort((a, b) => {
      const sa = a.type === "section" ? secOrder.get(a.id)! : (secOrder.get(a.sourceSectionId ?? "") ?? 999);
      const sb = b.type === "section" ? secOrder.get(b.id)! : (secOrder.get(b.sourceSectionId ?? "") ?? 999);
      if (sa !== sb) return sa - sb;
      return a.type === "section" ? -1 : b.type === "section" ? 1 : 0;
    });
    members.set(docId, list);
  }

  // edges to draw
  const drawn: Edge[] = [];
  const seen = new Set<string>();
  const docEdges = new Map<string, number>();
  for (const e of data.edges) {
    if (e.type === "CONTAINS") {
      // containment is shown by grouping; only draw section → fact when sections are visible
      const from = data.nodes.find((n) => n.id === e.from);
      if (!from || from.type !== "section" || !visibleTypes.has("section")) continue;
    }
    const s = shown.get(e.from);
    const t = shown.get(e.to);
    if (!s || !t || s === t) continue;
    const key = `${s}|${t}|${e.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    drawn.push({
      id: `e:${key}`,
      source: s,
      target: t,
      data: { edge: e, rawFrom: e.from, rawTo: e.to },
    });
    // inter-document layout edge (prerequisite doc → dependent doc so sources sit on the left)
    const ds = data.nodes.find((n) => n.id === e.from)?.sourceDocumentId ?? (docIds.has(e.from) ? e.from : null);
    const dt = data.nodes.find((n) => n.id === e.to)?.sourceDocumentId ?? (docIds.has(e.to) ? e.to : null);
    if (ds && dt && ds !== dt && e.type !== "CONTAINS") docEdges.set(`${dt}|${ds}`, (docEdges.get(`${dt}|${ds}`) ?? 0) + 1);
  }

  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 28, ranksep: 110, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));
  const groupH = (docId: string) => (collapsed.has(docId) ? COLLAPSED_H : HEADER + Math.max(1, members.get(docId)!.length) * (NODE_H + GAP) + PAD - GAP + 4);
  for (const d of data.documents) g.setNode(d.id, { width: GROUP_W, height: groupH(d.id) });
  for (const [k, w] of docEdges) {
    const [a, b] = k.split("|");
    g.setEdge(a, b, { weight: w });
  }
  dagre.layout(g);

  // Pack dagre ranks into columns of bounded height so the graph fills a wide viewport instead
  // of one very tall column. Documents with no cross-document links go to a final rank.
  const MAX_COL_H = 820;
  const linked = new Set<string>();
  for (const k of docEdges.keys()) k.split("|").forEach((id) => linked.add(id));
  const ranks = new Map<number, string[]>();
  for (const d of data.documents) {
    const rx = linked.has(d.id) ? Math.round(g.node(d.id)?.x ?? 0) : Number.MAX_SAFE_INTEGER;
    ranks.set(rx, [...(ranks.get(rx) ?? []), d.id]);
  }
  const pos = new Map<string, { x: number; y: number }>();
  let xCursor = 20;
  for (const rx of [...ranks.keys()].sort((a, b) => a - b)) {
    const ids = ranks.get(rx)!.sort((a, b) => (g.node(a)?.y ?? 0) - (g.node(b)?.y ?? 0));
    let yCursor = 20;
    for (const id of ids) {
      const h = groupH(id);
      if (yCursor > 20 && yCursor + h > MAX_COL_H) {
        xCursor += GROUP_W + 48;
        yCursor = 20;
      }
      pos.set(id, { x: xCursor + GROUP_W / 2, y: yCursor + h / 2 });
      yCursor += h + 28;
    }
    xCursor += GROUP_W + 150;
  }

  const nodes: Node[] = [];
  for (const d of data.documents) {
    const p = pos.get(d.id) ?? g.node(d.id);
    const h = groupH(d.id);
    const list = members.get(d.id)!;
    nodes.push({
      id: d.id,
      type: "doc",
      position: { x: (p?.x ?? 0) - GROUP_W / 2, y: (p?.y ?? 0) - h / 2 },
      data: {
        title: d.title,
        authoritative: !!d.authoritative,
        count: data.nodes.filter((n) => n.sourceDocumentId === d.id && n.type !== "section" && n.type !== "document").length,
        indexMethod: d.index_method,
        collapsed: collapsed.has(d.id),
        docId: d.id,
      } satisfies DocData,
      style: { width: GROUP_W, height: h },
      zIndex: 0,
    });
    if (collapsed.has(d.id)) continue;
    list.forEach((n, i) => {
      nodes.push({
        id: n.id,
        type: "fact",
        parentId: d.id,
        extent: "parent",
        position: { x: PAD, y: HEADER + i * (NODE_H + GAP) },
        data: { node: n } satisfies FactData,
        zIndex: 1,
      });
    });
  }
  return { nodes, edges: drawn };
}

// ───────────────────────── main component ─────────────────────────
function GraphInner(props: {
  impact?: ImpactOverlay | null;
  height?: number | string;
  compact?: boolean;
  animate?: boolean;
  onSelect?: (nodeId: string | null) => void;
  reloadKey?: number;
}) {
  const { data, error, loading, reload } = useApi<GraphData>("/api/graph");
  const firstLoad = useRef(true);
  useEffect(() => {
    if (firstLoad.current) {
      firstLoad.current = false;
      return;
    }
    void reload();
  }, [props.reloadKey, reload]);

  const [visibleTypes, setVisibleTypes] = useState<Set<string>>(() => new Set(FILTER_TYPES.filter((t) => t !== "section")));
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [whatIf, setWhatIf] = useState<(ImpactOverlay & { nodeId: string; affectedPct: number; docs: number }) | null>(null);
  const [whatIfLoading, setWhatIfLoading] = useState(false);
  const rf = useReactFlow();

  const layout = useMemo(() => (data ? buildLayout(data, visibleTypes, collapsed) : { nodes: [], edges: [] }), [data, visibleTypes, collapsed]);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  useEffect(() => {
    setNodes(layout.nodes);
    const t = setTimeout(() => void rf.fitView({ padding: 0.12, duration: 300 }), 60);
    return () => clearTimeout(t);
  }, [layout, setNodes, rf]);

  // active overlay: explicit what-if takes priority over the run overlay
  const overlay = whatIf ?? props.impact ?? null;
  const impactMap = useMemo(() => {
    if (!overlay) return null;
    const m = new Map<string, { depth: number; classification: string }>();
    for (const e of overlay.entries) m.set(e.nodeId, { depth: e.depth, classification: e.classification });
    return m;
  }, [overlay]);
  const roots = useMemo(() => new Set(overlay?.roots ?? []), [overlay]);
  const maxDepth = useMemo(() => Math.max(0, ...(overlay?.entries.map((e) => e.depth) ?? [0])), [overlay]);

  // progressive reveal by depth
  const [reveal, setReveal] = useState(Infinity);
  const shouldAnimate = !!overlay && (props.animate || !!whatIf);
  useEffect(() => {
    if (!shouldAnimate) {
      setReveal(Infinity);
      return;
    }
    setReveal(0);
    let d = 0;
    const iv = setInterval(() => {
      d++;
      setReveal(d);
      if (d > maxDepth) clearInterval(iv);
    }, 350);
    return () => clearInterval(iv);
  }, [overlay, shouldAnimate, maxDepth]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !data) return null;
    const ids = new Set<string>();
    for (const n of data.nodes) {
      if (`${n.label} ${n.key ?? ""} ${n.evidence ?? ""} ${n.value?.display ?? ""}`.toLowerCase().includes(q)) {
        ids.add(n.id);
        if (n.sourceDocumentId) ids.add(n.sourceDocumentId);
      }
    }
    return ids;
  }, [query, data]);
  useEffect(() => {
    if (!matches || !matches.size) return;
    const ids = [...matches].filter((id) => nodes.some((n) => n.id === id && n.type === "fact"));
    if (ids.length) void rf.fitView({ nodes: ids.map((id) => ({ id })), padding: 0.4, duration: 300, maxZoom: 1.3 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches]);

  const edges = useMemo<Edge[]>(() => {
    return layout.edges.map((e) => {
      const ge = (e.data as { edge: GEdge; rawFrom: string; rawTo: string }).edge;
      const raw = e.data as { rawFrom: string; rawTo: string };
      const depOf = (id: string) => (roots.has(id) ? 0 : impactMap?.get(id)?.depth);
      const dFrom = depOf(raw.rawFrom) ?? depOf(e.source);
      const dTo = depOf(raw.rawTo) ?? depOf(e.target);
      const onPath = !!impactMap && dFrom !== undefined && dTo !== undefined && dFrom > dTo;
      const revealed = onPath && dFrom! <= reveal;
      const cls = impactMap?.get(raw.rawFrom)?.classification ?? impactMap?.get(e.source)?.classification;
      const pathColor = revealed ? (IMPACT_META[cls ?? "requires_update"]?.hex ?? "#b45309") : null;
      const candidate = ge.status === "candidate";
      const weak = ge.type === "RELATES_TO";
      const base = ge.type === "CONTAINS" ? "#d4d4d8" : candidate ? "#c4c4cc" : ge.type === "CONTRADICTS" ? "#b91c1c" : "#a1a1aa";
      const stroke = pathColor ?? base;
      const dim = (!!impactMap && !onPath) || (!!matches && !(matches.has(raw.rawFrom) || matches.has(raw.rawTo)));
      return {
        ...e,
        type: "default",
        className: revealed && props.animate !== false ? "edge-flow" : undefined,
        label: candidate ? "candidate" : ge.type === "DERIVED_FROM" || ge.type === "CONTAINS" ? undefined : ge.type.replace("_", " ").toLowerCase(),
        labelStyle: { fill: "#52525b", fontSize: 9 },
        labelBgStyle: { fill: "#ffffff" },
        labelBgPadding: [3, 2] as [number, number],
        style: {
          stroke,
          strokeWidth: revealed ? 2 : 1.2,
          strokeDasharray: !revealed && (candidate || weak) ? "4 4" : undefined,
          opacity: dim ? 0.12 : candidate ? 0.7 : 0.9,
          transition: "opacity 300ms, stroke 300ms",
        },
        markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 14, height: 14 },
        zIndex: revealed ? 5 : 2,
      };
    });
  }, [layout.edges, impactMap, roots, reveal, matches, props.animate]);

  const toggle = useCallback((docId: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  }, []);

  const ctx: OverlayState = useMemo(
    () => ({ impact: impactMap, roots, reveal, matches, selected, collapsed, toggle }),
    [impactMap, roots, reveal, matches, selected, collapsed, toggle],
  );

  const select = (id: string | null) => {
    setSelected(id);
    props.onSelect?.(id);
  };

  const runWhatIf = async (nodeId: string) => {
    setWhatIfLoading(true);
    try {
      const r = await api<{ roots: string[]; entries: { nodeId: string; depth: number; classification: string }[]; totals: { affectedPct: number; affectedDocuments: number } }>(
        `/api/graph/blast?nodeId=${encodeURIComponent(nodeId)}`,
      );
      setWhatIf({ roots: r.roots, entries: r.entries, nodeId, affectedPct: r.totals.affectedPct, docs: r.totals.affectedDocuments });
    } finally {
      setWhatIfLoading(false);
    }
  };

  const byId = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n])), [data]);
  const docTitle = useMemo(() => new Map((data?.documents ?? []).map((d) => [d.id, d.title])), [data]);
  const sel = selected ? byId.get(selected) : null;
  const height = props.height ?? 640;

  if (error) return <div className="rounded-xl border border-red/30 bg-red/10 p-4 text-xs text-red">Failed to load graph: {error}</div>;

  return (
    <OverlayCtx.Provider value={ctx}>
      <div className="relative flex overflow-hidden rounded-xl border border-line bg-panel" style={{ height }}>
        <div className="relative min-w-0 flex-1">
          {loading && !data && (
            <div className="absolute inset-0 z-10 flex items-center justify-center">
              <Spinner />
            </div>
          )}
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onNodeClick={(_, n) => select(n.id)}
            onPaneClick={() => select(null)}
            fitView
            minZoom={0.15}
            maxZoom={2}
            nodesConnectable={false}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#e4e4e7" />
            <Controls showInteractive={false} position="bottom-left" />
            {!props.compact && (
              <MiniMap
                pannable
                zoomable
                position="bottom-right"
                maskColor="rgba(246,246,247,0.75)"
                nodeColor={(n) => {
                  if (roots.has(n.id)) return "#0a0a0a";
                  const i = impactMap?.get(n.id);
                  if (i) return IMPACT_META[i.classification]?.hex ?? "#b45309";
                  return n.type === "doc" ? "#e4e4e7" : "#d4d4d8";
                }}
                nodeStrokeWidth={0}
              />
            )}
          </ReactFlow>

          {!props.compact && (
            <div className="pointer-events-none absolute left-3 right-3 top-3 z-10 flex flex-wrap items-start gap-2">
              <div className="pointer-events-auto relative w-56">
                <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-faint" />
                <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search facts, keys, quotes…" className="pl-7" />
              </div>
              <div className="pointer-events-auto flex flex-wrap items-center gap-1 rounded-lg border border-line bg-panel/90 p-1 backdrop-blur">
                {FILTER_TYPES.map((t) => {
                  const on = visibleTypes.has(t);
                  return (
                    <button
                      key={t}
                      onClick={() =>
                        setVisibleTypes((prev) => {
                          const next = new Set(prev);
                          if (next.has(t)) next.delete(t);
                          else next.add(t);
                          return next;
                        })
                      }
                      className={cn(
                        "flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[11px] transition-colors",
                        on ? "bg-raised text-text" : "text-faint hover:text-muted",
                      )}
                    >
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: on ? TYPE_COLOR[t] : "#d4d4d8" }} />
                      {t}
                    </button>
                  );
                })}
              </div>
              <div className="pointer-events-auto flex items-center gap-1">
                <Button size="sm" variant="ghost" onClick={() => setCollapsed(new Set(data?.documents.map((d) => d.id) ?? []))}>
                  Collapse all
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setCollapsed(new Set())}>
                  Expand all
                </Button>
              </div>
              {whatIf && (
                <div className="pointer-events-auto ml-auto flex items-center gap-2 rounded-lg border border-violet/40 bg-violet/10 px-2.5 py-1.5 text-[11px] text-text">
                  <Zap className="h-3.5 w-3.5 text-violet" />
                  What-if: <b>{byId.get(whatIf.nodeId)?.label}</b> → {whatIf.docs} docs ({whatIf.affectedPct.toFixed(0)}%) in blast radius
                  <button className="cursor-pointer text-muted hover:text-text" onClick={() => setWhatIf(null)} title="Clear what-if">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {!props.compact && sel && (
          <aside className="w-[320px] shrink-0 overflow-y-auto border-l border-line bg-panel p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] uppercase tracking-wider text-faint">{sel.type}</div>
                <div className="mt-0.5 text-sm font-semibold text-text">{sel.label}</div>
                {sel.sourceDocumentId && sel.type !== "document" && <div className="mt-0.5 text-xs text-muted">{docTitle.get(sel.sourceDocumentId)}</div>}
              </div>
              <button className="cursor-pointer text-faint hover:text-text" onClick={() => select(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Badge tone={ORIGIN_META[sel.origin]?.tone ?? "neutral"} title={ORIGIN_META[sel.origin]?.hint}>
                origin: {ORIGIN_META[sel.origin]?.label ?? sel.origin}
              </Badge>
              <Badge tone={sel.status === "synchronized" ? "green" : sel.status === "removed" ? "red" : "neutral"}>{sel.status}</Badge>
              <Badge tone={sel.verification === "verified" ? "green" : "amber"}>{sel.verification}</Badge>
              <Badge>conf {sel.confidence.toFixed(2)}</Badge>
              <Badge>v{sel.version}</Badge>
            </div>
            {sel.origin === "fixture" && (
              <p className="mt-2 text-[11px] leading-snug text-faint">Fixture data: hand-written for the NovaPay demo, not extracted by Gemini.</p>
            )}
            {sel.key && <div className="mono mt-3 text-[11px] text-muted">{sel.key}</div>}
            {sel.value && (
              <div className="mt-3 rounded-lg border border-line bg-panel-2 p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-faint">Value · {sel.value.role}</div>
                <div className="mono mt-1 text-base text-text">{sel.value.display ?? sel.value.amount.toLocaleString("en-IN")}</div>
                <div className="text-[11px] text-muted">
                  {sel.value.kind}
                  {sel.value.unit ? ` · ${sel.value.unit}` : ""}
                  {sel.value.formula ? " · derived by formula" : ""}
                </div>
              </div>
            )}
            {(sel.evidence || (sel.type === "section" && sel.content)) && (
              <div className="mt-3">
                <div className="text-[10px] uppercase tracking-wider text-faint">Source evidence</div>
                <blockquote className="mt-1 border-l-2 border-violet/60 pl-2.5 text-[12px] leading-relaxed text-muted">
                  {(sel.evidence ?? sel.content).slice(0, 600)}
                </blockquote>
              </div>
            )}
            <EdgeList title="Depends on (outgoing)" edges={data?.edges.filter((e) => e.from === sel.id && e.type !== "CONTAINS") ?? []} other={(e) => e.to} byId={byId} docTitle={docTitle} onPick={select} />
            <EdgeList title="Dependents (incoming)" edges={data?.edges.filter((e) => e.to === sel.id && e.type !== "CONTAINS") ?? []} other={(e) => e.from} byId={byId} docTitle={docTitle} onPick={select} />
            <Button className="mt-4 w-full" variant="primary" loading={whatIfLoading} onClick={() => void runWhatIf(sel.id)}>
              <Crosshair className="h-3.5 w-3.5" /> What if this changes?
            </Button>
            <p className="mt-1.5 text-[10px] text-faint">Deterministic reverse-dependency traversal — no model call.</p>
          </aside>
        )}
      </div>
    </OverlayCtx.Provider>
  );
}

function EdgeList({
  title,
  edges,
  other,
  byId,
  docTitle,
  onPick,
}: {
  title: string;
  edges: GEdge[];
  other: (e: GEdge) => string;
  byId: Map<string, GNode>;
  docTitle: Map<string, string>;
  onPick: (id: string) => void;
}) {
  return (
    <div className="mt-4">
      <div className="text-[10px] uppercase tracking-wider text-faint">
        {title} · {edges.length}
      </div>
      {edges.length === 0 && <div className="mt-1 text-[11px] text-faint">None</div>}
      <div className="mt-1.5 space-y-1.5">
        {edges.map((e) => {
          const o = byId.get(other(e));
          return (
            <button key={e.id} onClick={() => onPick(other(e))} className="w-full cursor-pointer rounded-md border border-line bg-panel-2 p-2 text-left hover:border-line-2">
              <div className="flex items-center gap-1.5">
                <Badge tone={e.status === "candidate" ? "blue" : e.type === "CONTRADICTS" ? "red" : "neutral"}>{e.type}</Badge>
                {e.status === "candidate" && <Badge tone="blue">candidate</Badge>}
                <span className="ml-auto text-[10px] text-faint">{e.origin}</span>
              </div>
              <div className="mt-1 truncate text-[12px] text-text">{o?.label ?? other(e)}</div>
              {o?.sourceDocumentId && <div className="truncate text-[10px] text-faint">{docTitle.get(o.sourceDocumentId)}</div>}
              {e.evidence && <div className="mt-1 line-clamp-2 text-[10.5px] text-muted">{e.evidence}</div>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function KnowledgeGraph(props: {
  impact?: ImpactOverlay | null;
  height?: number | string;
  compact?: boolean;
  animate?: boolean;
  onSelect?: (nodeId: string | null) => void;
  reloadKey?: number;
}) {
  return (
    <ReactFlowProvider>
      <GraphInner {...props} />
    </ReactFlowProvider>
  );
}

/** Legend for impact classes and edge semantics (used by the graph page). */
export function GraphLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-muted">
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-full bg-violet shadow-[0_0_8px_rgba(10,10,10,0.8)]" /> changed source
      </span>
      {["requires_update", "possibly_affected", "requires_review", "already_synchronized", "blocked_conflict"].map((k) => (
        <span key={k} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: IMPACT_META[k].hex }} /> {IMPACT_META[k].label}
        </span>
      ))}
      <span className="mx-1 h-3 w-px bg-line-2" />
      <span className="flex items-center gap-1.5">
        <svg width="34" height="8">
          <line x1="2" y1="4" x2="28" y2="4" stroke="#a1a1aa" strokeWidth="1.5" />
          <path d="M26 1 L32 4 L26 7 Z" fill="#a1a1aa" />
        </svg>
        dependent → prerequisite
      </span>
      <span className="flex items-center gap-1.5">
        <svg width="34" height="8">
          <line x1="2" y1="4" x2="32" y2="4" stroke="#c4c4cc" strokeWidth="1.5" strokeDasharray="4 4" />
        </svg>
        candidate / weak
      </span>
    </div>
  );
}
