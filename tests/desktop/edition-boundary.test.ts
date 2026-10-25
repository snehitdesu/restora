/**
 * RESTORA Desktop module boundaries (desktop-first separation, Phase 2; docs/desktop-architecture.md).
 *
 * Deferred features (lib/edition.ts) keep their code, but the core restaurant paths must not need it to load or run:
 *
 *  - start-up, the worker, the scheduler, the API router and every core service never statically import the Cloud Sync
 *    client or loop: they are loaded on demand, only where Cloud Sync (or a mirrored cloud order) can apply;
 *  - the kitchen / payment hooks never statically import the ordering-platform push modules;
 *  - loading a deferred module does no work by itself (no network call, no timer), so a static import from a shared
 *    module (the worker, growthHooks) costs nothing on a desktop that never calls it.
 *
 * `import type` is erased at build time and does not count.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = path.resolve(__dirname, "../../src");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

const rel = (p: string) => path.relative(SRC, p).replace(/\\/g, "/");

function resolveSpec(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const c of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) if (fs.existsSync(c)) return rel(c);
  return null;
}

/** Static (value) imports and re-exports of every source file, as src-relative paths. */
function importGraph(): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  for (const f of walk(SRC)) {
    const text = fs.readFileSync(f, "utf8");
    const deps = new Set<string>();
    for (const m of text.matchAll(/^\s*(?:import|export)\s+(type\s+)?[^'";]*?from\s+["']([^"']+)["']/gm)) {
      if (m[1]) continue;
      const r = resolveSpec(f, m[2]);
      if (r) deps.add(r);
    }
    for (const m of text.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) {
      const r = resolveSpec(f, m[1]);
      if (r) deps.add(r);
    }
    graph.set(rel(f), [...deps]);
  }
  return graph;
}

/** Every module statically reachable from `root` that matches `target`, with the import chain that reaches it. */
function reach(graph: Map<string, string[]>, root: string, target: RegExp): string[] {
  const prev = new Map<string, string | null>([[root, null]]);
  const queue = [root];
  const hits: string[] = [];
  while (queue.length) {
    const f = queue.shift()!;
    for (const d of graph.get(f) ?? []) {
      if (prev.has(d)) continue;
      prev.set(d, f);
      queue.push(d);
      if (target.test(d)) {
        const chain: string[] = [];
        for (let c: string | null | undefined = d; c; c = prev.get(c)) chain.unshift(c);
        hits.push(chain.join(" > "));
      }
    }
  }
  return hits;
}

/** The Cloud Sync client and loop (talks to the hosted restaurant). desktopDb / dormant only read local tables. */
const CLOUD_SYNC = /^server\/sync\/(scheduler|runner|cloudClient|cloudFeed|link|device|mirror|mirrorGuard|guestQr)\.ts$/;
const PLATFORM_PUSH = /^server\/services\/(aggregatorSync|aggregatorMenu)\.ts$/;

/** Services that exist for a deferred feature (they may use each other freely). */
const DEFERRED_SERVICES = new Set([
  "aggregatorFinance", "aggregatorMenu", "aggregatorSync", "campaigns", "consent", "coupons", "couponPricing", "feedbackLoop",
  "growthSettings", "guestOrdering", "loyaltyTiers", "mobile", "paymentRecovery", "referrals", "upsell", "webhooks", "webhookTenant",
]);

describe("RESTORA Desktop module boundaries", () => {
  const graph = importGraph();
  const coreServices = [...graph.keys()].filter((f) => /^server\/services\/[^/]+\.ts$/.test(f) && !DEFERRED_SERVICES.has(path.basename(f, ".ts")));

  it("finds the modules it checks (guards the guard)", () => {
    for (const f of ["instrumentation-node.ts", "server/ops/worker.ts", "server/ops/scheduled.ts", "server/api/router.ts", "server/services/integrationHooks.ts", "server/sync/mirrorGuard.ts", "server/sync/cloudClient.ts"]) {
      expect(graph.has(f), f).toBe(true);
    }
    expect(coreServices.length).toBeGreaterThan(50);
    expect(reach(graph, "server/sync/mirrorGuard.ts", CLOUD_SYNC).length).toBeGreaterThan(0); // the scan does follow imports
  });

  it.each(["instrumentation-node.ts", "server/ops/worker.ts", "server/ops/scheduled.ts", "server/api/router.ts"])(
    "%s does not statically load the Cloud Sync client or loop",
    (root) => expect(reach(graph, root, CLOUD_SYNC)).toEqual([]),
  );

  it("no core service statically loads the Cloud Sync client or loop", () => {
    expect(coreServices.flatMap((f) => reach(graph, f, CLOUD_SYNC))).toEqual([]);
  });

  it("the kitchen / payment hooks do not statically load the ordering-platform push modules", () => {
    expect(reach(graph, "server/services/integrationHooks.ts", PLATFORM_PUSH)).toEqual([]);
    expect(reach(graph, "server/services/payment.ts", PLATFORM_PUSH)).toEqual([]);
    expect(reach(graph, "server/services/kot.ts", PLATFORM_PUSH)).toEqual([]);
  });
});

describe("loading a deferred module does no work by itself", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    "@/server/sync/scheduler", "@/server/sync/runner", "@/server/sync/cloudClient", "@/server/sync/cloudFeed", "@/server/sync/link",
    "@/server/sync/device", "@/server/sync/mirror", "@/server/sync/mirrorGuard", "@/server/sync/guestQr",
    "@/server/services/aggregatorSync", "@/server/services/aggregatorMenu", "@/server/services/campaigns", "@/server/services/referrals",
    "@/server/services/feedbackLoop", "@/server/services/paymentRecovery", "@/server/services/guestOrdering",
  ])("%s", async (mod) => {
    // Shared dependencies (the database client, logging) load first, so only the module's own top level is measured.
    await import("@/server/db/client");
    await import("@/server/observability/log");
    vi.resetModules();
    await import("@/server/db/client");
    await import("@/server/observability/log");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    await import(/* @vite-ignore */ mod);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(intervalSpy).not.toHaveBeenCalled();
    expect(timeoutSpy).not.toHaveBeenCalled();
  });
});
