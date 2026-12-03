/**
 * Deterministic numeric value extraction and style-preserving formatting.
 * Handles ₹ / Rs. / INR / $ amounts, Indian (1,49,700) and Western (5,988,000) grouping,
 * scale words (lakh, crore, million, k) and percentages.
 */

export type ValueKind = "currency" | "percent" | "number";
export type Grouping = "indian" | "western" | "none";

export interface ValueMention {
  raw: string;
  start: number;
  end: number;
  amount: number;
  kind: ValueKind;
  currency: "INR" | "USD" | null;
  prefix: string;
  numberText: string;
  suffix: string;
  scale: number;
  grouping: Grouping;
  decimals: number;
}

const SCALE_WORDS: Record<string, number> = {
  lakh: 1e5,
  lakhs: 1e5,
  lac: 1e5,
  l: 1e5,
  crore: 1e7,
  crores: 1e7,
  cr: 1e7,
  million: 1e6,
  mn: 1e6,
  m: 1e6,
  k: 1e3,
};

const CURRENCY_RE =
  /(₹\s?|Rs\.?\s?|INR\s?|\$\s?)(\d[\d,]*(?:\.\d+)?)(\s?(?:lakhs?|lac|crores?|Cr|million|mn|M|k|K|L)(?![\p{L}]))?/gu;
const PERCENT_RE = /(?<![\d.,])(\d+(?:\.\d+)?)(\s?%)/g;
const NUMBER_RE = /(?<![\p{L}\d.,₹$])(\d[\d,]*(?:\.\d+)?)(?![\d]|[\p{L}])/gu;

export function detectGrouping(numberText: string): Grouping {
  if (!numberText.includes(",")) return "none";
  const intPart = numberText.split(".")[0];
  if (/^\d{1,2}(,\d{2})+,\d{3}$/.test(intPart) && !/^\d{1,3}(,\d{3})+$/.test(intPart)) return "indian";
  return "western";
}

function parseNumber(text: string): number {
  return Number(text.replace(/,/g, ""));
}

export function extractValues(text: string): ValueMention[] {
  const out: ValueMention[] = [];
  const taken: [number, number][] = [];
  const overlaps = (s: number, e: number) => taken.some(([a, b]) => s < b && e > a);

  for (const m of text.matchAll(CURRENCY_RE)) {
    const start = m.index!;
    const prefix = m[1];
    const numberText = m[2].replace(/,$/, "");
    const suffix = m[3] ?? "";
    const scale = suffix ? SCALE_WORDS[suffix.trim().toLowerCase()] ?? 1 : 1;
    const raw = prefix + numberText + suffix;
    const end = start + raw.length;
    out.push({
      raw,
      start,
      end,
      amount: parseNumber(numberText) * scale,
      kind: "currency",
      currency: prefix.trim().startsWith("$") ? "USD" : "INR",
      prefix,
      numberText,
      suffix,
      scale,
      grouping: detectGrouping(numberText),
      decimals: (numberText.split(".")[1] ?? "").length,
    });
    taken.push([start, end]);
  }
  for (const m of text.matchAll(PERCENT_RE)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (overlaps(start, end)) continue;
    out.push({
      raw: m[0],
      start,
      end,
      amount: parseNumber(m[1]),
      kind: "percent",
      currency: null,
      prefix: "",
      numberText: m[1],
      suffix: m[2],
      scale: 1,
      grouping: "none",
      decimals: (m[1].split(".")[1] ?? "").length,
    });
    taken.push([start, end]);
  }
  for (const m of text.matchAll(NUMBER_RE)) {
    const numberText = m[1].replace(/,$/, "");
    const start = m.index!;
    const end = start + numberText.length;
    if (overlaps(start, end)) continue;
    out.push({
      raw: numberText,
      start,
      end,
      amount: parseNumber(numberText),
      kind: "number",
      currency: null,
      prefix: "",
      numberText,
      suffix: "",
      scale: 1,
      grouping: detectGrouping(numberText),
      decimals: (numberText.split(".")[1] ?? "").length,
    });
  }
  return out.filter((v) => Number.isFinite(v.amount)).sort((a, b) => a.start - b.start);
}

export function formatNumber(n: number, grouping: Grouping, decimals: number): string {
  const fixed = Number(n.toFixed(decimals));
  if (grouping === "none") return fixed.toFixed(decimals);
  return fixed.toLocaleString(grouping === "indian" ? "en-IN" : "en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Re-render a new amount in exactly the same style as an existing mention. */
export function formatLike(mention: ValueMention, amount: number): string {
  let grouping = mention.grouping;
  // A grouped number that crosses into a range where the grouping is ambiguous keeps its style;
  // an ungrouped number that grows past 4 digits stays ungrouped (we never add commas).
  const scaled = amount / mention.scale;
  if (grouping === "none") grouping = "none";
  return mention.prefix + formatNumber(scaled, grouping, mention.decimals) + mention.suffix;
}

/** Equality at the precision a mention displays. */
export function sameDisplayedAmount(mention: ValueMention, amount: number): boolean {
  const factor = Math.pow(10, mention.decimals) / mention.scale;
  return Math.round(mention.amount * factor) === Math.round(amount * factor);
}

export function amountsEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(1e-9, Math.abs(a) * 1e-9);
}

/** Canonical human string for an amount, used in UI/event payloads. */
export function describeAmount(amount: number, kind: ValueKind, currency: string | null, unit?: string | null) {
  const n = amount.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const base = kind === "currency" ? `${currency === "USD" ? "$" : "₹"}${n}` : kind === "percent" ? `${n}%` : n;
  if (!unit) return base;
  // "INR/month" → "₹699/month" (the currency symbol already carries the currency)
  const u = unit.replace(/^(INR|USD)\s*/i, "");
  return u.startsWith("/") ? `${base}${u}` : u ? `${base} ${u}` : base;
}
