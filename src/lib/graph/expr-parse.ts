/**
 * Tiny, safe arithmetic parser for model-proposed formulas like "{fct_a} * 12 * {fct_b}".
 * No eval: only numbers, {ref}, + - * / and parentheses are accepted.
 */
import type { Expr } from "./types";

export function parseFormula(src: string, allowedRefs: Set<string>): Expr {
  const tokens = src.match(/\{[^}]+\}|\d+(?:\.\d+)?|[()+\-*/×÷]/g) ?? [];
  const joined = tokens.join("");
  if (joined.replace(/\s/g, "") !== src.replace(/\s/g, "")) throw new Error(`unsupported characters in formula: ${src}`);
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];

  const primary = (): Expr => {
    const t = next();
    if (t === undefined) throw new Error("unexpected end of formula");
    if (t === "(") {
      const e = additive();
      if (next() !== ")") throw new Error("missing )");
      return e;
    }
    if (t.startsWith("{")) {
      const ref = t.slice(1, -1).trim();
      if (!allowedRefs.has(ref)) throw new Error(`formula references unknown id ${ref}`);
      return { ref };
    }
    const n = Number(t);
    if (!Number.isFinite(n)) throw new Error(`bad token ${t}`);
    return { const: n };
  };
  const multiplicative = (): Expr => {
    let left = primary();
    while (peek() && "*/×÷".includes(peek()!)) {
      const op = next()!;
      const right = primary();
      left = { op: op === "*" || op === "×" ? "mul" : "div", args: [left, right] };
    }
    return left;
  };
  const additive = (): Expr => {
    let left = multiplicative();
    while (peek() === "+" || peek() === "-") {
      const op = next()!;
      const right = multiplicative();
      left = { op: op === "+" ? "add" : "sub", args: [left, right] };
    }
    return left;
  };
  const e = additive();
  if (i !== tokens.length) throw new Error(`trailing tokens in formula: ${src}`);
  return e;
}
