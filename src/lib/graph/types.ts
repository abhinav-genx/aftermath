export const NODE_TYPES = [
  "document",
  "section",
  "fact",
  "entity",
  "decision",
  "requirement",
  "value",
  "artifact",
  "task",
  "cached_output",
  "reference",
  "version",
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const EDGE_TYPES = [
  "DEPENDS_ON",
  "DERIVED_FROM",
  "REFERENCES",
  "CONTAINS",
  "GENERATED_BY",
  "USED_BY",
  "SUPERSEDES",
  "CONTRADICTS",
  "RELATES_TO",
] as const;
export type EdgeType = (typeof EDGE_TYPES)[number];

/** Formula AST for deterministically derived values. */
export type Expr =
  | { op: "mul" | "add" | "sub" | "div"; args: Expr[] }
  | { op: "round"; args: [Expr]; digits?: number }
  | { ref: string }
  | { const: number };

export type ValueRole = "source" | "mention" | "derived" | "semantic" | "independent";

export interface FactValue {
  amount: number;
  kind: "currency" | "percent" | "number";
  currency?: string | null;
  unit?: string | null;
  role: ValueRole;
  formula?: Expr;
  /** The literal text as it appears in the source (e.g. "₹5,988,000"). */
  display?: string;
  /** root node id -> root content hash this node was last synchronised against */
  syncedTo?: Record<string, string>;
}

export interface GNode {
  id: string;
  type: NodeType;
  key: string | null;
  label: string;
  content: string;
  value: FactValue | null;
  sourceDocumentId: string | null;
  sourceSectionId: string | null;
  hash: string;
  confidence: number;
  status: string;
  verification: string;
  origin: string;
  evidence: string | null;
  version: number;
}

export interface GEdge {
  id: string;
  from: string; // dependent
  to: string; // prerequisite
  type: EdgeType;
  confidence: number;
  status: "confirmed" | "candidate";
  origin: string;
  evidence: string | null;
}

export type ImpactClass =
  | "requires_update"
  | "possibly_affected"
  | "requires_review"
  | "unaffected"
  | "already_synchronized"
  | "blocked_conflict";

export const IMPACT_SEVERITY: Record<ImpactClass, number> = {
  blocked_conflict: 5,
  requires_review: 4,
  requires_update: 3,
  possibly_affected: 2,
  already_synchronized: 1,
  unaffected: 0,
};
