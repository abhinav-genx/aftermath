import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { MIGRATIONS } from "./schema";
import { getConfig } from "../config";

type SQLValue = string | number | bigint | null | Uint8Array;
export type Row = Record<string, SQLValue>;

export class Database {
  readonly raw: DatabaseSync;
  private txDepth = 0;

  constructor(file: string) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.raw = new DatabaseSync(file);
    this.raw.exec("PRAGMA journal_mode = WAL;");
    this.raw.exec("PRAGMA foreign_keys = ON;");
    this.raw.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  private migrate() {
    const current = Number((this.raw.prepare("PRAGMA user_version").get() as Row).user_version);
    for (let i = current; i < MIGRATIONS.length; i++) {
      this.raw.exec("BEGIN");
      try {
        this.raw.exec(MIGRATIONS[i]);
        this.raw.exec(`PRAGMA user_version = ${i + 1}`);
        this.raw.exec("COMMIT");
      } catch (e) {
        this.raw.exec("ROLLBACK");
        throw e;
      }
    }
  }

  all<T = Row>(sql: string, ...params: SQLValue[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[];
  }
  get<T = Row>(sql: string, ...params: SQLValue[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined;
  }
  run(sql: string, ...params: SQLValue[]) {
    return this.raw.prepare(sql).run(...params);
  }

  /** Insert a row from an object. Undefined values are skipped. */
  insert(table: string, obj: Record<string, unknown>) {
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined);
    const sql = `INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`;
    return this.run(sql, ...keys.map((k) => toSql(obj[k])));
  }

  update(table: string, idCol: string, id: string, obj: Record<string, unknown>) {
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined);
    if (!keys.length) return;
    const sql = `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE ${idCol} = ?`;
    return this.run(sql, ...keys.map((k) => toSql(obj[k])), id);
  }

  /**
   * Run `fn` atomically. Nested calls use savepoints, so inner failures roll back only their
   * own work when caught, and an uncaught error rolls back the whole outer transaction.
   */
  tx<T>(fn: () => T): T {
    const depth = this.txDepth;
    const sp = `sp_${depth}`;
    this.raw.exec(depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${sp}`);
    this.txDepth++;
    try {
      const out = fn();
      if (out instanceof Promise) throw new Error("db.tx callback must be synchronous");
      this.txDepth--;
      this.raw.exec(depth === 0 ? "COMMIT" : `RELEASE ${sp}`);
      return out;
    } catch (e) {
      this.txDepth--;
      this.raw.exec(depth === 0 ? "ROLLBACK" : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw e;
    }
  }

  close() {
    this.raw.close();
  }
}

function toSql(v: unknown): SQLValue {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string" || typeof v === "number" || typeof v === "bigint") return v;
  if (v instanceof Uint8Array) return v;
  return JSON.stringify(v);
}

const g = globalThis as unknown as { __aftermathDb?: Database; __aftermathDbOverride?: Database };

/** Process-wide database handle (survives Next.js hot reloads). */
export function getDb(): Database {
  if (g.__aftermathDbOverride) return g.__aftermathDbOverride;
  if (!g.__aftermathDb) g.__aftermathDb = new Database(getConfig().dbPath);
  return g.__aftermathDb;
}

/** Tests: swap in an isolated database (e.g. ":memory:"). */
export function setDbForTesting(db: Database | undefined) {
  g.__aftermathDbOverride = db;
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function parseJson<T>(s: unknown, fallback: T): T {
  if (typeof s !== "string" || !s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export function audit(
  workspaceId: string | null,
  actor: string,
  action: string,
  targetType?: string,
  targetId?: string,
  details?: unknown,
) {
  getDb().insert("audit_logs", {
    id: newId("aud"),
    workspace_id: workspaceId,
    actor,
    action,
    target_type: targetType ?? null,
    target_id: targetId ?? null,
    details_json: details === undefined ? null : JSON.stringify(details),
    created_at: nowIso(),
  });
}
