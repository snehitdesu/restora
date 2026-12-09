/**
 * Pure helpers for scripts/ops/copy-restaurant.ts (one-time copy of a local RESTORA Desktop restaurant into an EMPTY
 * hosted PostgreSQL database). No I/O here, so every rule is unit-tested (tests/ops/copy-restaurant.test.ts).
 *
 * Source facts (RESTORA Desktop, SQLite through Prisma):
 *  - DateTime is stored as INTEGER milliseconds since 1970 (UTC);
 *  - Boolean as INTEGER 0 / 1;
 *  - Decimal as INTEGER or REAL (numeric affinity); text as TEXT.
 * Target types come from PostgreSQL's catalog (udt_name): timestamp, bool, numeric, int4, int8, float8, text, jsonb...
 */
import { createHash } from "node:crypto";

/**
 * Tables deliberately NOT copied, with the reason shown in the report. Everything else is copied.
 * Tables that exist only in the desktop edition (CloudLink, CloudRecordMap, SyncOperation) are absent from the hosted
 * schema and are skipped automatically.
 */
/**
 * Tables that may already hold rows in an otherwise empty target: a freshly deployed hosted server counts sign-in
 * attempts (a smoke test's wrong password) before anything is copied. Not copied, no foreign keys, safe to leave.
 */
export const TRANSIENT_TARGET_TABLES: ReadonlySet<string> = new Set(["RateLimitWindow"]);

export const EXCLUDED_TABLES: Record<string, string> = {
  Session: "sign-in sessions belong to this computer; everyone signs in again on the hosted site",
  PasswordToken: "one-time password links expire; issue new ones on the hosted site if needed",
  Terminal: "counter enrolments are bound to this computer's browser; enrol counters again on the hosted site",
  DevicePairing: "device pairings are bound to this computer",
  RateLimitWindow: "temporary sign-in rate-limit counters",
  OwnerSignup: "pending website sign-ups for new restaurants (not part of a restaurant)",
  PrintStation: "print-station tokens are created on the hosted site",
};

/** The PostgreSQL types the converter understands (udt_name). Anything else stops the copy before writing. */
export const SUPPORTED_TYPES = new Set(["text", "varchar", "bpchar", "bool", "int2", "int4", "int8", "float4", "float8", "numeric", "timestamp", "timestamptz", "date", "jsonb", "json"]);

export type SqliteValue = string | number | bigint | null | Uint8Array;

/** Decimal text without trailing zeros: "12.30" -> "12.3", "5.000" -> "5", "-0.0" -> "0". */
export function canonicalDecimal(v: string): string {
  const t = v.trim();
  if (!/^-?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(t)) throw new Error(`Not a decimal number: ${t}`);
  // Exponent forms come only from very small REALs; render them in plain notation.
  let s = /e/i.test(t) ? Number(t).toFixed(20) : t;
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  if (s === "-0") s = "0";
  return s;
}

/** Number of decimal places of a canonical decimal string ("12.345" -> 3, "12" -> 0). */
export function decimalPlaces(v: string): number {
  const c = canonicalDecimal(v);
  const i = c.indexOf(".");
  return i < 0 ? 0 : c.length - i - 1;
}

/**
 * Round a decimal string to `scale` places the way PostgreSQL's numeric(p, s) does (half away from zero), exactly
 * (string / BigInt arithmetic, no floating point). "5743.125", 2 -> "5743.13"; "-0.005", 2 -> "-0.01".
 */
export function roundToScale(v: string, scale: number): string {
  const c = canonicalDecimal(v);
  if (decimalPlaces(c) <= scale) return c;
  const neg = c.startsWith("-");
  const [int, frac] = (neg ? c.slice(1) : c).split(".");
  const keep = frac.slice(0, scale);
  const next = Number(frac[scale]);
  let digits = BigInt(int + keep);
  if (next >= 5) digits += 1n;
  let s = digits.toString().padStart(scale + 1, "0");
  if (scale > 0) s = `${s.slice(0, s.length - scale)}.${s.slice(s.length - scale)}`;
  const out = canonicalDecimal(s);
  return neg && out !== "0" ? `-${out}` : out;
}

/** A SQLite value converted to the text PostgreSQL accepts for a column of type `udt` (null stays null). */
export function toPgParam(v: SqliteValue, udt: string): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Uint8Array) throw new Error("Binary values are not expected in RESTORA tables");
  switch (udt) {
    case "bool":
      if (v === 1 || v === 1n || v === "1" || v === "true") return "true";
      if (v === 0 || v === 0n || v === "0" || v === "false") return "false";
      throw new Error(`Not a boolean: ${String(v)}`);
    case "timestamp":
    case "timestamptz":
    case "date": {
      const ms = typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : /^\d+$/.test(v) ? Number(v) : Date.parse(v);
      if (!Number.isFinite(ms)) throw new Error(`Not a date: ${String(v)}`);
      return new Date(ms).toISOString();
    }
    case "numeric":
      return canonicalDecimal(String(v));
    case "int2":
    case "int4":
    case "int8": {
      const s = String(v);
      if (!/^-?\d+$/.test(s)) throw new Error(`Not an integer: ${s}`);
      return s;
    }
    case "float4":
    case "float8":
      return String(Number(v));
    default:
      return String(v);
  }
}

/**
 * The same value read back from either side, in one comparable form:
 *  - from SQLite: as converted by toPgParam;
 *  - from PostgreSQL through Prisma raw queries: Date, Decimal (has toFixed), boolean, number, bigint, string.
 */
export function normalizeForChecksum(v: unknown, udt: string): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "boolean") return v ? "true" : "false";
  if (udt === "numeric") return canonicalDecimal(typeof v === "object" && v !== null && "toFixed" in v ? (v as { toString(): string }).toString() : String(v));
  if (udt === "timestamp" || udt === "timestamptz" || udt === "date") return toPgParam(v as SqliteValue, udt);
  if (udt === "bool") return toPgParam(v as SqliteValue, udt);
  if (udt === "float4" || udt === "float8") return String(Number(v));
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** SHA-256 over the table's rows (each row: its column values in column order), independent of row order. */
export function tableChecksum(columns: string[], rows: (string | null)[][]): string {
  const lines = rows.map((r) => JSON.stringify(r)).sort();
  const h = createHash("sha256");
  h.update(JSON.stringify(columns));
  for (const l of lines) h.update(`${l}\n`);
  return h.digest("hex");
}

export type ForeignKey = { table: string; refTable: string; columns: string[] };

/**
 * Tables in an order where every table comes after the tables it references. Self-references are ignored here
 * (orderSelfReferencing handles them). A cycle between different tables cannot be inserted in one pass without
 * deferrable constraints, so it is reported instead of guessed.
 */
export function topoOrder(tables: string[], fks: ForeignKey[], ignore: ReadonlySet<ForeignKey> = new Set()): string[] {
  const set = new Set(tables);
  const deps = new Map<string, Set<string>>(tables.map((t) => [t, new Set<string>()]));
  for (const fk of fks) {
    if (ignore.has(fk) || fk.table === fk.refTable || !set.has(fk.table) || !set.has(fk.refTable)) continue;
    deps.get(fk.table)!.add(fk.refTable);
  }
  const out: string[] = [];
  const done = new Set<string>();
  let progress = true;
  while (out.length < tables.length && progress) {
    progress = false;
    for (const t of [...tables].sort()) {
      if (done.has(t)) continue;
      if ([...deps.get(t)!].every((d) => done.has(d))) {
        out.push(t);
        done.add(t);
        progress = true;
      }
    }
  }
  if (out.length < tables.length) {
    const left = tables.filter((t) => !done.has(t));
    throw new Error(`Tables reference each other in a cycle and cannot be ordered: ${left.join(", ")}`);
  }
  return out;
}

/**
 * Insert order for tables that may reference each other in a cycle. A cycle is broken only through OPTIONAL references
 * (every column of the foreign key nullable): those rows are inserted with the reference empty and the reference is set
 * afterwards in the same transaction ("deferred"). A cycle made only of required references is reported.
 */
export function planInsertOrder(tables: string[], fks: ForeignKey[], isOptional: (fk: ForeignKey) => boolean): { order: string[]; deferred: ForeignKey[] } {
  const deferred = new Set<ForeignKey>();
  for (;;) {
    try {
      return { order: topoOrder(tables, fks, deferred), deferred: [...deferred] };
    } catch (e) {
      const left = String((e as Error).message).split(": ").slice(1).join(": ").split(", ");
      const inCycle = new Set(left);
      const breakable = fks.filter((fk) => !deferred.has(fk) && fk.table !== fk.refTable && inCycle.has(fk.table) && inCycle.has(fk.refTable) && isOptional(fk));
      if (!breakable.length) throw e;
      for (const fk of breakable) deferred.add(fk);
    }
  }
}

/**
 * Rows of a self-referencing table (for example a category with a parent) ordered so that a referenced row is always
 * inserted before the rows that point at it. `idOf` and `parentsOf` read the row's own id and its referenced ids.
 */
export function orderSelfReferencing<T>(rows: T[], idOf: (r: T) => string, parentsOf: (r: T) => (string | null)[]): T[] {
  const ids = new Set(rows.map(idOf));
  const placed = new Set<string>();
  const out: T[] = [];
  let pending = rows;
  while (pending.length) {
    const next: T[] = [];
    for (const r of pending) {
      const ready = parentsOf(r).every((p) => p === null || p === idOf(r) || !ids.has(p) || placed.has(p));
      if (ready) {
        out.push(r);
        placed.add(idOf(r));
      } else next.push(r);
    }
    if (next.length === pending.length) throw new Error(`Rows reference each other in a cycle (${next.length} rows)`);
    pending = next;
  }
  return out;
}

/** postgresql://user:password@host:port/db?x -> "host:port/db" (never print credentials). */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}`;
  } catch {
    return "(unreadable address)";
  }
}
