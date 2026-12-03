import type { Expr } from "./types";

export function evaluate(expr: Expr, lookup: (id: string) => number | undefined): number {
  if ("const" in expr) return expr.const;
  if ("ref" in expr) {
    const v = lookup(expr.ref);
    if (v === undefined || !Number.isFinite(v)) throw new Error(`formula reference ${expr.ref} has no value`);
    return v;
  }
  const vals = expr.args.map((a) => evaluate(a, lookup));
  switch (expr.op) {
    case "mul":
      return vals.reduce((a, b) => a * b, 1);
    case "add":
      return vals.reduce((a, b) => a + b, 0);
    case "sub":
      return vals.slice(1).reduce((a, b) => a - b, vals[0]);
    case "div":
      return vals.slice(1).reduce((a, b) => {
        if (b === 0) throw new Error("division by zero in formula");
        return a / b;
      }, vals[0]);
    case "round": {
      const f = Math.pow(10, expr.digits ?? 0);
      return Math.round(vals[0] * f) / f;
    }
  }
}

export function formulaRefs(expr: Expr | undefined): string[] {
  if (!expr) return [];
  if ("ref" in expr) return [expr.ref];
  if ("const" in expr) return [];
  return expr.args.flatMap(formulaRefs);
}

export function renderFormula(expr: Expr, name: (id: string) => string): string {
  if ("const" in expr) return String(expr.const);
  if ("ref" in expr) return name(expr.ref);
  const sym = { mul: " × ", add: " + ", sub: " − ", div: " ÷ ", round: "" }[expr.op];
  if (expr.op === "round") return `round(${renderFormula(expr.args[0], name)})`;
  return `(${expr.args.map((a) => renderFormula(a, name)).join(sym)})`;
}

/** Replace refs (e.g. fixture keys) with node ids. */
export function mapRefs(expr: Expr, f: (ref: string) => string): Expr {
  if ("const" in expr) return expr;
  if ("ref" in expr) return { ref: f(expr.ref) };
  if (expr.op === "round") return { op: "round", args: [mapRefs(expr.args[0], f)], digits: expr.digits };
  return { op: expr.op, args: expr.args.map((a) => mapRefs(a, f)) };
}
