import { sha256 } from "./hash";

export interface ParsedSection {
  position: number;
  heading: string;
  /** Exact raw slice of the document (including heading line and trailing whitespace). */
  content: string;
  hash: string;
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const MAX_PARAGRAPH_SECTION = 1200;

/** Normalise line endings and strip control characters that are never meaningful in text. */
export function sanitizeText(input: string): string {
  return input
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

/**
 * Split a document into meaningful sections. Markdown headings define sections; plain text is
 * split into paragraph groups. Invariant: sections.map(s => s.content).join("") === content.
 */
export function splitSections(content: string): ParsedSection[] {
  const lines = content.split(/(?<=\n)/); // keep newline at the end of each line
  const starts: { line: number; heading: string }[] = [];
  let inFence = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) return;
    const m = HEADING.exec(line.replace(/\n$/, ""));
    if (m) starts.push({ line: i, heading: m[2].trim() });
  });

  const raw: { heading: string; content: string }[] = [];
  if (starts.length === 0) {
    raw.push(...splitParagraphs(content));
  } else {
    const pre = lines.slice(0, starts[0].line).join("");
    for (let s = 0; s < starts.length; s++) {
      const end = s + 1 < starts.length ? starts[s + 1].line : lines.length;
      let body = lines.slice(starts[s].line, end).join("");
      if (s === 0 && pre) {
        if (pre.trim()) raw.push({ heading: "Preamble", content: pre });
        else body = pre + body; // whitespace-only preamble is folded in to preserve the invariant
      }
      raw.push({ heading: starts[s].heading, content: body });
    }
  }
  return raw.map((r, position) => ({ position, heading: r.heading, content: r.content, hash: sha256(r.content) }));
}

function splitParagraphs(content: string): { heading: string; content: string }[] {
  if (!content) return [{ heading: "Body", content: "" }];
  const parts = content.split(/(?<=\n\s*\n)/); // paragraph chunks keep their trailing blank line
  const out: { heading: string; content: string }[] = [];
  let buf = "";
  for (const p of parts) {
    if (buf && buf.length + p.length > MAX_PARAGRAPH_SECTION) {
      out.push({ heading: titleFrom(buf), content: buf });
      buf = "";
    }
    buf += p;
  }
  if (buf) out.push({ heading: titleFrom(buf), content: buf });
  return out;
}

function titleFrom(text: string): string {
  const words = text.trim().split(/\s+/).slice(0, 7).join(" ");
  return words.length > 60 ? words.slice(0, 57) + "…" : words || "Body";
}

export function joinSections(sections: { content: string }[]): string {
  return sections.map((s) => s.content).join("");
}

/** Normalised form for formatting-insensitive comparison. */
export function normalizeForCompare(text: string): string {
  return text
    .replace(/[*_`>#~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function wordSet(text: string): Set<string> {
  return new Set(normalizeForCompare(text).split(/[^\p{L}\p{N}₹$%]+/u).filter(Boolean));
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}
