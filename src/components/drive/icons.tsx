/** File-type glyphs in the style of a cloud drive (colour identifies the format at a glance). */
import { cn } from "@/lib/utils";

const META: Record<string, { label: string; bg: string }> = {
  pdf: { label: "PDF", bg: "#d93025" },
  docx: { label: "W", bg: "#2b579a" },
  md: { label: "MD", bg: "#18181b" },
  txt: { label: "TXT", bg: "#5f6368" },
  pptx: { label: "P", bg: "#c43e1c" },
  png: { label: "IMG", bg: "#6d28d9" },
};

export function FileIcon({ format, size = 20, className }: { format: string; size?: number; className?: string }) {
  const m = META[format] ?? META.md;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={cn("shrink-0", className)} aria-label={m.label}>
      <path d="M5 2.5h9.5L19.5 7.5V21a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5Z" fill={m.bg} />
      <path d="M14.5 2.5V7a.5.5 0 0 0 .5.5h4.5" fill="#fff" fillOpacity=".35" />
      <text x="12" y="17" textAnchor="middle" fontSize={m.label.length > 2 ? 5.2 : 6.5} fontWeight="700" fill="#fff" fontFamily="Arial, sans-serif">
        {m.label}
      </text>
    </svg>
  );
}

export function FolderIcon({ size = 20, sample, className }: { size?: number; sample?: boolean; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={cn("shrink-0", className)} aria-hidden>
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.38a1.5 1.5 0 0 1 1.06.44L11.5 7h8A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5v-11Z" fill={sample ? "#71717a" : "#3f3f46"} />
      {sample && <path d="m12 10.2.9 1.83 2.02.3-1.46 1.42.35 2.01L12 14.8l-1.8.95.34-2.01-1.46-1.42 2.02-.3.9-1.83Z" fill="#fff" />}
    </svg>
  );
}

export function fmtBytes(n: number | null | undefined) {
  if (!n) return "—";
  if (n < 1024) return `${n} bytes`;
  if (n < 1048576) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
}

export function fmtModified(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
