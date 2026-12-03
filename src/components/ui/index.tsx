"use client";
/**
 * Small component kit following shadcn/ui conventions (cva variants + cn + forwardRef-free
 * React 19 props), styled for AfterMath's monochrome (black-on-white) theme.
 */
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn, type Tone } from "@/lib/utils";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-text/30 cursor-pointer",
  {
    variants: {
      variant: {
        primary: "bg-text text-white hover:bg-[#27272a]",
        secondary: "bg-panel text-text border border-line-2 hover:bg-raised shadow-[0_1px_0_rgba(0,0,0,0.03)]",
        ghost: "text-muted hover:text-text hover:bg-raised",
        outline: "border border-line-2 text-text hover:bg-raised",
        danger: "bg-red/10 text-red border border-red/30 hover:bg-red/20",
        success: "bg-green/10 text-green border border-green/30 hover:bg-green/20",
        cyan: "bg-text text-white hover:bg-[#27272a]",
      },
      size: { sm: "h-7 px-2.5 text-xs", md: "h-8 px-3", lg: "h-10 px-4 text-sm", icon: "h-8 w-8" },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

export function Button({
  className,
  variant,
  size,
  loading,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants> & { loading?: boolean }) {
  return (
    <button className={cn(buttonVariants({ variant, size }), className)} disabled={loading || props.disabled} {...props}>
      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {children}
    </button>
  );
}

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-lg border border-line bg-panel shadow-[0_1px_2px_rgba(0,0,0,0.04)]", className)} {...props} />;
}

export function CardHeader({
  title,
  description,
  actions,
  icon,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-3 border-b border-line px-4 py-3", className)}>
      <div className="flex min-w-0 items-start gap-2.5">
        {icon && <div className="mt-0.5 text-muted">{icon}</div>}
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-text">{title}</div>
          {description && <div className="mt-0.5 text-xs text-muted">{description}</div>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

const toneClass: Record<Tone, string> = {
  neutral: "bg-raised text-muted border-line",
  violet: "bg-text text-white border-text",
  cyan: "bg-raised text-text border-line-2",
  amber: "bg-amber/10 text-amber border-amber/30",
  green: "bg-green/10 text-green border-green/30",
  red: "bg-red/10 text-red border-red/30",
  blue: "bg-blue/10 text-blue border-blue/30",
};

export function Badge({ tone = "neutral", className, children, title }: { tone?: Tone; className?: string; children: React.ReactNode; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-none", toneClass[tone], className)}>
      {children}
    </span>
  );
}

export function Dot({ tone = "neutral", pulse }: { tone?: Tone; pulse?: boolean }) {
  const c = { neutral: "bg-faint", violet: "bg-violet", cyan: "bg-cyan", amber: "bg-amber", green: "bg-green", red: "bg-red", blue: "bg-blue" }[tone];
  return (
    <span className="relative inline-flex h-2 w-2">
      {pulse && <span className={cn("absolute inline-flex h-full w-full animate-ping rounded-full opacity-60", c)} />}
      <span className={cn("relative inline-flex h-2 w-2 rounded-full", c)} />
    </span>
  );
}

export function Input({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "h-8 w-full rounded-md border border-line-2 bg-panel px-2.5 text-[13px] text-text placeholder:text-faint focus:border-text focus:ring-2 focus:ring-text/10 focus:outline-none",
        className,
      )}
      {...props}
    />
  );
}

export function Textarea({ className, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        "w-full rounded-md border border-line-2 bg-panel px-3 py-2 text-[13px] text-text placeholder:text-faint focus:border-text focus:ring-2 focus:ring-text/10 focus:outline-none",
        className,
      )}
      {...props}
    />
  );
}

export function Stat({
  label,
  value,
  hint,
  tone,
  icon,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: Tone;
  icon?: React.ReactNode;
}) {
  const c = tone ? { neutral: "text-text", violet: "text-violet", cyan: "text-cyan", amber: "text-amber", green: "text-green", red: "text-red", blue: "text-blue" }[tone] : "text-text";
  return (
    <Card className="px-4 py-3.5">
      <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-faint">
        {label}
        {icon && <span className="text-faint">{icon}</span>}
      </div>
      <div className={cn("mt-1.5 text-2xl font-semibold tracking-tight tabular-nums", c)}>{value}</div>
      {hint && <div className="mt-1 text-xs text-muted">{hint}</div>}
    </Card>
  );
}

export function Empty({ icon, title, children }: { icon?: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {icon && <div className="text-faint">{icon}</div>}
      <div className="text-sm font-medium text-text">{title}</div>
      {children && <div className="max-w-md text-xs text-muted">{children}</div>}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn("h-4 w-4 animate-spin text-muted", className)} />;
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: React.ReactNode }[] }) {
  return (
    <div className="inline-flex rounded-lg border border-line bg-panel-2 p-0.5">
      {items.map((i) => (
        <button
          key={i.value}
          onClick={() => onChange(i.value)}
          className={cn(
            "rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
            value === i.value ? "bg-panel text-text shadow-[0_0_0_1px_var(--line-2),0_1px_2px_rgba(0,0,0,0.05)]" : "text-muted hover:text-text",
          )}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-text">{title}</h1>
        {description && <p className="mt-1 max-w-3xl text-[13px] text-muted">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function ErrorNote({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return <div className="rounded-lg border border-red/30 bg-red/10 px-3 py-2 text-xs text-red">{children}</div>;
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="mono rounded border border-line-2 bg-raised px-1 py-0.5 text-[10px] text-muted">{children}</kbd>;
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cn("relative h-4.5 w-8 rounded-full border transition-colors", checked ? "border-text bg-text" : "border-line-2 bg-raised")}
      >
        <span className={cn("absolute top-0.5 h-3 w-3 rounded-full transition-all", checked ? "left-4 bg-white" : "left-0.5 bg-faint")} />
      </button>
      {label}
    </label>
  );
}
