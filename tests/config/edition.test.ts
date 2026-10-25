/**
 * The edition switch (lib/edition.ts, server/config/edition.ts): hosted serves everything, RESTORA Desktop serves
 * none of the deferred features unless AHAROS_DESKTOP_FEATURES re-enables one, and nothing else can turn one on.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enabledFeatures, featureEnabled, FEATURE_SCOPE, FEATURES, parseFeatureList } from "@/lib/edition";
import { assertFeature, currentEdition, isFeatureEnabled, servedFeatures } from "@/server/config/edition";
import { NotFoundError } from "@/server/db/scope";
import { dormantSyncState, dormantSyncWarning } from "@/server/sync/dormant";

afterEach(() => vi.unstubAllEnvs());
const envOf = (e: Record<string, string | undefined>) => e as unknown as NodeJS.ProcessEnv;

describe("editions", () => {
  it("is the desktop exactly when AHAROS_DESKTOP=1", () => {
    expect(currentEdition(envOf({ AHAROS_DESKTOP: "1" }))).toBe("desktop");
    for (const v of [undefined, "", "0", "true", "yes", " 1"]) expect(currentEdition(envOf({ AHAROS_DESKTOP: v })), String(v)).toBe("hosted");
  });

  it("hosted serves every feature; the desktop serves none by default", () => {
    expect(enabledFeatures("hosted")).toEqual([...FEATURES]);
    expect(enabledFeatures("desktop")).toEqual([]);
    expect(servedFeatures(envOf({}))).toEqual([...FEATURES]);
    expect(servedFeatures(envOf({ AHAROS_DESKTOP: "1" }))).toEqual([]);
  });

  it("AHAROS_DESKTOP_FEATURES only enables, ignores unknown names and spacing", () => {
    expect([...parseFeatureList(" cloudSync , nonsense,,growth ,CLOUDSYNC")]).toEqual(["cloudSync", "growth"]);
    expect([...parseFeatureList(undefined)]).toEqual([]);
    const env = envOf({ AHAROS_DESKTOP: "1", AHAROS_DESKTOP_FEATURES: "cloudSync,__proto__,constructor" });
    expect(servedFeatures(env)).toEqual(["cloudSync"]);
    expect(isFeatureEnabled("guestQr", env)).toBe(false);
    // On hosted it changes nothing (everything is served already).
    expect(servedFeatures(envOf({ AHAROS_DESKTOP_FEATURES: "cloudSync" }))).toEqual([...FEATURES]);
    expect(featureEnabled("growth", "desktop", new Set(["growth"]))).toBe(true);
  });

  it("assertFeature answers like an unknown endpoint where the feature is not served", () => {
    vi.stubEnv("AHAROS_DESKTOP", "1");
    for (const f of FEATURES) {
      const e = (() => { try { assertFeature(f); } catch (x) { return x; } })();
      expect(e, f).toBeInstanceOf(NotFoundError);
      expect((e as Error).message).toBe("Unknown endpoint");
    }
    vi.stubEnv("AHAROS_DESKTOP", "0");
    for (const f of FEATURES) expect(() => assertFeature(f)).not.toThrow();
  });

  it("documents what every switch covers", () => {
    expect(Object.keys(FEATURE_SCOPE).sort()).toEqual([...FEATURES].sort());
  });
});

describe("Cloud Sync left dormant on a desktop", () => {
  const fake = (links: number, pending: number, conflict: number) => {
    const where: unknown[] = [];
    return {
      where,
      db: {
        cloudLink: { count: vi.fn(async () => links) },
        syncOperation: { count: vi.fn(async (a: { where: { status: string } }) => { where.push(a.where); return a.where.status === "PENDING" ? pending : conflict; }) },
      },
    };
  };

  it("finds a leftover link and queue without touching them (only counts)", async () => {
    const f = fake(1, 3, 1);
    const s = await dormantSyncState(f.db);
    expect(s).toEqual({ linked: 1, pending: 3, attention: 1 });
    expect(f.where).toEqual([{ status: "PENDING" }, { status: "CONFLICT" }]);
    const w = dormantSyncWarning(s)!;
    expect(w).toMatch(/1 cloud link\(s\), 3 queued and 1 conflicting/);
    expect(w).toMatch(/Nothing was sent, revoked or deleted/);
    expect(w).toMatch(/re-enable Cloud Sync/);
  });

  it("says nothing for a desktop that was never linked", async () => {
    expect(dormantSyncWarning(await dormantSyncState(fake(0, 0, 0).db))).toBeNull();
  });
});

describe("core code does not depend on Cloud Sync", () => {
  // Every API response goes through respond.ts, and the Tables screen is core: neither may load the Cloud Sync code,
  // which RESTORA Desktop does not serve. (Types shared with the sync API live in lib/sync/wire.ts.)
  it.each(["src/server/api/respond.ts", "src/features/backoffice/tables.tsx"])("%s imports nothing from server/sync", (file) => {
    const source = readFileSync(path.join(process.cwd(), file), "utf8");
    expect(source).not.toMatch(/from "@\/server\/sync\//);
  });

  it("the cloud errors respond.ts maps are the very classes the sync client throws", async () => {
    const neutral = await import("@/server/api/cloudErrors");
    const client = await import("@/server/sync/cloudClient");
    expect(client.CloudAuthError).toBe(neutral.CloudAuthError);
    expect(client.CloudOfflineError).toBe(neutral.CloudOfflineError);
    expect(client.CloudUnavailableError).toBe(neutral.CloudUnavailableError);
  });
});
