/**
 * TEST SUPPORT: read every API route table from source (createRouter / createGuestRouter), with each route's
 * authorization declaration. Shared by the perimeter test (completeness) and the Stage A4 route sweep.
 */
import fs from "node:fs";
import path from "node:path";

export const API_DIR = path.join(process.cwd(), "src", "app", "api");

export type ParsedRoute = {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  public: boolean;
  reauth: string | null;
  feature: string | null;
  /** Declared permission(s) (any-of), null when none is declared. */
  permission: string[] | null;
  /** Declared access class ("signed-in"), null when none is declared. */
  access: string | null;
};

export type RouteFile = { file: string; abs: string; kind: "router" | "guest" | "handwritten"; src: string; routes: ParsedRoute[] };

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name === "route.ts") out.push(p);
  }
  return out;
}

export const relRoute = (abs: string) => path.relative(API_DIR, abs).split(path.sep).join("/");

/** Parse a route table: each entry's attributes are the text from `{ method, path` up to its `handler:`. */
export function parseRouterTable(src: string): ParsedRoute[] {
  // Anchored on `method:` (not the brace): a comment may sit between `{` and the first key.
  const re = /\bmethod:\s*"(GET|POST|PATCH|DELETE)"\s*,\s*path:\s*"([^"]*)"/g;
  const starts: Array<{ i: number; method: ParsedRoute["method"]; path: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) starts.push({ i: m.index, method: m[1] as ParsedRoute["method"], path: m[2] });
  return starts.map((s, k) => {
    const body = src.slice(s.i, k + 1 < starts.length ? starts[k + 1].i : src.length);
    const handlerAt = body.search(/handler\s*:/);
    const attrs = handlerAt >= 0 ? body.slice(0, handlerAt) : body;
    const perm = /permission:\s*(\[[^\]]*\]|"[^"]*")/.exec(attrs)?.[1];
    return {
      method: s.method,
      path: s.path,
      public: /public:\s*true/.test(attrs),
      reauth: /reauth:\s*"([^"]+)"/.exec(attrs)?.[1] ?? null,
      feature: /feature:\s*"([^"]+)"/.exec(attrs)?.[1] ?? null,
      permission: perm === undefined ? null : [...perm.matchAll(/"([^"]*)"/g)].map((x) => x[1]),
      access: /access:\s*"([^"]*)"/.exec(attrs)?.[1] ?? null,
    };
  });
}

export function routeFiles(): RouteFile[] {
  return walk(API_DIR).map((abs) => {
    const src = fs.readFileSync(abs, "utf8");
    const kind = src.includes("createGuestRouter(") ? "guest" : src.includes("createRouter(") ? "router" : "handwritten";
    return { file: relRoute(abs), abs, kind, src, routes: kind === "handwritten" ? [] : parseRouterTable(src) };
  });
}
