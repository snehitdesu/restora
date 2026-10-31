/**
 * Bound a parsed JSON value before Zod sees it.
 *
 * Zod 3 (GHSA-mrhx-c7xc-m3w5) builds one issue per failing array element and
 * only then applies `.max()`. A 1 MB body of invalid elements can exhaust
 * memory during `.parse()`. Walking the tree here and refusing an oversized
 * array, depth, or node count happens first. This does not patch Zod.
 */
import { ValidationError } from "@/server/db/scope";

/** Largest array any RESTORA request schema accepts (stock-count material ids / entries). */
export const MAX_JSON_ARRAY = 2000;
export const MAX_JSON_DEPTH = 32;
/** 2,000 rows with a handful of fields, plus headroom. */
export const MAX_JSON_NODES = 50_000;

export function assertJsonBounds(value: unknown): void {
  let nodes = 0;
  const walk = (v: unknown, depth: number): void => {
    if (++nodes > MAX_JSON_NODES) throw new ValidationError("Payload too large");
    if (depth > MAX_JSON_DEPTH) throw new ValidationError("Payload too large");
    if (Array.isArray(v)) {
      if (v.length > MAX_JSON_ARRAY) throw new ValidationError("Payload too large");
      for (const item of v) walk(item, depth + 1);
      return;
    }
    if (v !== null && typeof v === "object") {
      for (const key of Object.keys(v as object)) walk((v as Record<string, unknown>)[key], depth + 1);
    }
  };
  walk(value, 0);
}
