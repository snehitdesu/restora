/**
 * Sign-up's optional "Start with the Coders' Cafe starter data" (complete step). The import is the shared
 * services/codersCafeData.ts importer (RESTORA Desktop's first run), run as the new owner inside the creating
 * transaction. Against the test database; email goes to an in-memory mailbox, nothing external is called.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ set: (n: string, v: string) => void jar.set(n, v), get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined) }),
  headers: async () => new Headers(),
}));

import { prisma } from "@/server/db/client";
import { buildAccessContext } from "@/server/auth/context";
import { resetRateLimitStoreForTests } from "@/server/api/rateLimit";
import type { ResendMessage } from "@/server/auth/passwordResetMail";
import {
  checkOwnerSignup, completeOwnerSignup, requestOwnerSignup, setSignupMailer, setSignupStarterImporter, signupStarterDataOffered, SignupStarterDataError,
} from "@/server/auth/ownerSignup";
import { buildCodersCafePlan, codersCafeDataBundled, importCodersCafeData } from "@/server/services/codersCafeData";
import { STARTER_TABLE_CODES } from "@/server/services/starterMenu";
import * as review from "../../prisma/coders-cafe/source/review";
import { SIGNUP_STARTER_FAILED_MESSAGE, SIGNUP_STARTER_NOT_OFFERED_MESSAGE } from "@/constants/signup";
import { POST as checkRoute } from "@/app/api/auth/signup/check/route";
import { POST as completeRoute } from "@/app/api/auth/signup/complete/route";

const RUN = Date.now().toString(36);
const GOOD = "Tandoor!Night77";
const ENV_KEYS = ["RESTORA_SIGNUP_ENABLED", "RESTORA_SIGNUP_STARTER_DATA", "RESTORA_SIGNUP_STARTER_DATA_EMAILS", "PUBLIC_BASE_URL", "AHAROS_DESKTOP"] as const;
const saved: Record<string, string | undefined> = {};
const LONG = 120_000;

let mailbox: ResendMessage[] = [];
let seq = 0;
let ipSeq = 0;
const plan = buildCodersCafePlan();

/**
 * A pending sign-up whose link is in the mailbox: returns the raw token and the organization name. `approved` adds the
 * address to the operator's starter-data list (RESTORA_SIGNUP_STARTER_DATA_EMAILS), as an operator would for one owner.
 */
async function pending(tag: string, approved = true) {
  const organizationName = `Starter ${tag} ${RUN} ${++seq}`;
  const to = `starter-${tag}-${RUN}-${seq}@signup.test`;
  if (approved) process.env.RESTORA_SIGNUP_STARTER_DATA_EMAILS = [process.env.RESTORA_SIGNUP_STARTER_DATA_EMAILS, to.toUpperCase()].filter(Boolean).join(", ");
  await requestOwnerSignup(prisma, { organizationName, outletName: "Main branch", ownerName: "Asha Rao", email: to });
  const m = [...mailbox].reverse().find((x) => x.to === to)!;
  return { token: /#token=([A-Za-z0-9_-]{43})/.exec(m.text)![1], organizationName, email: to };
}

/** Everything the starter data would put in a workspace (organization-scoped counts). */
async function contents(organizationId: string) {
  const [menuCategories, menuItems, materials, recipes, vendors, vendorPrices, tables, openingStock, units] = await Promise.all([
    prisma.menuCategory.count({ where: { organizationId } }),
    prisma.menuItem.count({ where: { organizationId } }),
    prisma.material.count({ where: { organizationId } }),
    prisma.recipe.count({ where: { organizationId } }),
    prisma.vendor.count({ where: { organizationId } }),
    prisma.vendorMaterial.count({ where: { organizationId } }),
    prisma.restaurantTable.count({ where: { organizationId } }),
    prisma.inventoryLedger.count({ where: { organizationId, txnType: "OPENING_BALANCE" } }),
    prisma.unit.count({ where: { organizationId } }),
  ]);
  return { menuCategories, menuItems, materials, recipes, vendors, vendorPrices, tables, openingStock, units };
}
const EMPTY = { menuCategories: 0, menuItems: 0, materials: 0, recipes: 0, vendors: 0, vendorPrices: 0, tables: 0, openingStock: 0, units: 0 };

const req = (path: string, body: unknown) =>
  new NextRequest(`http://localhost/api/auth/signup/${path}`, {
    method: "POST",
    headers: { host: "localhost", origin: "http://localhost", "content-type": "application/json", "x-forwarded-for": `10.78.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}` },
    body: JSON.stringify(body),
  });

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
});
beforeEach(() => {
  process.env.RESTORA_SIGNUP_ENABLED = "true";
  process.env.RESTORA_SIGNUP_STARTER_DATA = "true";
  process.env.RESTORA_SIGNUP_STARTER_DATA_EMAILS = "";
  process.env.PUBLIC_BASE_URL = "https://restora.test";
  delete process.env.AHAROS_DESKTOP;
  mailbox = [];
  jar.clear();
  setSignupMailer(async (m) => void mailbox.push(m));
  setSignupStarterImporter(null);
  resetRateLimitStoreForTests();
});
afterEach(() => {
  setSignupMailer(null);
  setSignupStarterImporter(null);
  for (const k of ENV_KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  resetRateLimitStoreForTests();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("the operator's switch", () => {
  it("needs sign-up open, the switch on AND the exact address on the operator's list; never on desktop", () => {
    const e = (over: Record<string, string>) => ({ RESTORA_SIGNUP_ENABLED: "true", RESTORA_SIGNUP_STARTER_DATA: "true", RESTORA_SIGNUP_STARTER_DATA_EMAILS: "owner@cafe.example, second@cafe.example", ...over }) as unknown as NodeJS.ProcessEnv;
    expect(signupStarterDataOffered("owner@cafe.example", e({}))).toBe(true);
    expect(signupStarterDataOffered(" Second@Cafe.Example ", e({}))).toBe(true);
    // The switch alone offers it to nobody.
    expect(signupStarterDataOffered("owner@cafe.example", e({ RESTORA_SIGNUP_STARTER_DATA_EMAILS: "" }))).toBe(false);
    expect(signupStarterDataOffered("stranger@cafe.example", e({}))).toBe(false);
    // No domains or wildcards.
    expect(signupStarterDataOffered("anyone@cafe.example", e({ RESTORA_SIGNUP_STARTER_DATA_EMAILS: "@cafe.example, *@cafe.example, *" }))).toBe(false);
    expect(signupStarterDataOffered("owner@cafe.example", e({ RESTORA_SIGNUP_STARTER_DATA: "yes" }))).toBe(false);
    expect(signupStarterDataOffered("owner@cafe.example", e({ RESTORA_SIGNUP_STARTER_DATA: "" }))).toBe(false);
    expect(signupStarterDataOffered("owner@cafe.example", e({ RESTORA_SIGNUP_ENABLED: "" }))).toBe(false);
    expect(signupStarterDataOffered("owner@cafe.example", e({ AHAROS_DESKTOP: "1" }))).toBe(false);
    // A build carrying the invented stand-ins (the Antideploy upload) offers nothing, whatever the settings.
    expect(signupStarterDataOffered("owner@cafe.example", e({}), false)).toBe(false);
  });

  it("recognises the real files and the Antideploy stand-ins", () => {
    expect(codersCafeDataBundled()).toBe(true); // this checkout has the real files
    expect(codersCafeDataBundled("0".repeat(64))).toBe(false); // deploy/antideploy/synthetic
    expect(codersCafeDataBundled("")).toBe(false);
  });

  it("switch on but the address is not on the list: not offered, a ticked request is refused and the link stays usable", async () => {
    process.env.RESTORA_SIGNUP_STARTER_DATA_EMAILS = "someone-else@signup.test";
    const p = await pending("unlisted", false);
    expect(await checkOwnerSignup(prisma, { token: p.token })).toMatchObject({ state: "ready", starterDataOffered: false });
    await expect(completeOwnerSignup(prisma, { token: p.token, password: GOOD, starterData: true })).rejects.toMatchObject({ status: 422, message: SIGNUP_STARTER_NOT_OFFERED_MESSAGE });
    expect(await prisma.organization.count({ where: { name: p.organizationName } })).toBe(0);
    expect(await checkOwnerSignup(prisma, { token: p.token })).toMatchObject({ state: "ready" });
  });

  it("switched off: the link page does not offer it and a ticked request is refused without using the link", async () => {
    delete process.env.RESTORA_SIGNUP_STARTER_DATA;
    const p = await pending("off");
    expect(await checkOwnerSignup(prisma, { token: p.token })).toMatchObject({ state: "ready", starterDataOffered: false });
    await expect(completeOwnerSignup(prisma, { token: p.token, password: GOOD, starterData: true })).rejects.toMatchObject({ status: 422, message: SIGNUP_STARTER_NOT_OFFERED_MESSAGE });
    expect(await prisma.organization.count({ where: { name: p.organizationName } })).toBe(0);
    expect(await checkOwnerSignup(prisma, { token: p.token })).toMatchObject({ state: "ready" });
    // Unticked still works exactly as before.
    const done = await completeOwnerSignup(prisma, { token: p.token, password: GOOD });
    expect(done.starter).toBeNull();
    expect(await contents(done.organizationId)).toEqual(EMPTY);
  });

  it("switched on: the link page offers it", async () => {
    const p = await pending("on");
    expect(await checkOwnerSignup(prisma, { token: p.token })).toMatchObject({ state: "ready", starterDataOffered: true });
  });
});

describe("unticked (the default)", () => {
  it("creates a normal empty workspace that still goes through onboarding", async () => {
    const p = await pending("empty");
    const done = await completeOwnerSignup(prisma, { token: p.token, password: GOOD, starterData: false });
    expect(done.starter).toBeNull();
    expect(await contents(done.organizationId)).toEqual(EMPTY);
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: done.organizationId } })).setupCompleted).toBe(false);
  });
});

describe("ticked", () => {
  it(
    "imports the Coders' Cafe dataset into the new workspace only, as its owner, and completes setup",
    async () => {
      // Another tenant that already holds the same data (as a desktop café would): it must not block or be touched.
      const other = await completeOwnerSignup(prisma, { token: (await pending("other")).token, password: GOOD, starterData: true });
      const otherBefore = await contents(other.organizationId);
      const otherAudits = await prisma.auditLog.count({ where: { organizationId: other.organizationId } });

      const p = await pending("full");
      const done = await completeOwnerSignup(prisma, { token: p.token, password: GOOD, starterData: true });
      const org = done.organizationId;

      expect(await contents(org)).toEqual({
        menuCategories: plan.categories.length, // 16
        menuItems: plan.items.length, // 149
        materials: plan.materials.length, // 172: ingredients, packaging, prepared items
        recipes: plan.items.length + plan.preps.length, // every item + 43 batch recipes
        vendors: review.SUPPLIERS.length,
        vendorPrices: review.SUPPLIER_PRICES.length,
        tables: STARTER_TABLE_CODES.length,
        openingStock: review.OPENING_STOCK.length,
        units: 6,
      });
      expect(plan.categories.length).toBe(16);
      expect(plan.items.length).toBe(149);
      const tables = await prisma.restaurantTable.findMany({ where: { organizationId: org }, select: { code: true, outletId: true }, orderBy: { code: "asc" } });
      expect(tables.map((t) => t.code)).toEqual(STARTER_TABLE_CODES);
      expect(new Set(tables.map((t) => t.outletId))).toEqual(new Set([done.outletId]));
      expect(await prisma.inventoryLedger.count({ where: { organizationId: org, outletId: done.outletId, txnType: "OPENING_BALANCE" } })).toBe(review.OPENING_STOCK.length);
      // Drafts stay drafts, suppliers stay pending.
      expect(await prisma.vendor.count({ where: { organizationId: org, status: "PENDING" } })).toBe(review.SUPPLIERS.length);
      expect(await prisma.recipeVersion.count({ where: { organizationId: org, status: "DRAFT" } })).toBeGreaterThan(0);
      expect((await prisma.organization.findUniqueOrThrow({ where: { id: org } })).setupCompleted).toBe(true);
      expect(done.starter).toMatchObject({ menuItems: 149, tablesCreated: STARTER_TABLE_CODES, openingStockLines: review.OPENING_STOCK.length, setupCompleted: true });

      // Audited under the new owner's name, in the new organization; the SIGNUP row records the choice.
      const foreignActor = await prisma.auditLog.count({ where: { organizationId: org, actorId: { not: done.user.id } } });
      expect(foreignActor).toBe(0);
      const signup = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: org, action: "SIGNUP" } });
      expect(JSON.parse(signup.after!)).toMatchObject({ starterData: true, source: "website_signup" });
      expect(await prisma.auditLog.count({ where: { organizationId: org, entityType: "MenuItem", action: "CREATE" } })).toBe(149);

      // The other tenant is exactly as it was.
      expect(await contents(other.organizationId)).toEqual(otherBefore);
      expect(await prisma.auditLog.count({ where: { organizationId: other.organizationId } })).toBe(otherAudits);
    },
    LONG,
  );

  it("the request cannot name a tenant or an outlet", async () => {
    const victim = await completeOwnerSignup(prisma, { token: (await pending("victim")).token, password: GOOD });
    const p = await pending("aim");
    for (const extra of [{ organizationId: victim.organizationId }, { outletId: victim.outletId }]) {
      await expect(completeOwnerSignup(prisma, { token: p.token, password: GOOD, starterData: true, ...extra })).rejects.toMatchObject({ name: "ZodError" });
    }
    expect(await contents(victim.organizationId)).toEqual(EMPTY);
    expect(await checkOwnerSignup(prisma, { token: p.token })).toMatchObject({ state: "ready" });
    const r = await completeRoute(req("complete", { token: p.token, password: GOOD, starterData: true, outletId: victim.outletId }));
    expect(r.status).toBe(422);
    expect(await contents(victim.organizationId)).toEqual(EMPTY);
  });

  it(
    "a failed import creates nothing, leaves the link usable and says so; a retry then imports once",
    async () => {
      const p = await pending("fail");
      // Nothing may be left behind: no row of any kind the import writes outside an existing organization (other test
      // files write to the same database in parallel, so whole-table counts would be flaky).
      const orphans = async () => {
        const where = { organizationId: { notIn: (await prisma.organization.findMany({ select: { id: true } })).map((o) => o.id) } };
        return Promise.all([prisma.material.count({ where }), prisma.menuItem.count({ where }), prisma.recipe.count({ where }), prisma.vendor.count({ where }), prisma.restaurantTable.count({ where }), prisma.inventoryLedger.count({ where }), prisma.auditLog.count({ where })]);
      };
      const none = [0, 0, 0, 0, 0, 0, 0];
      // The real importer writes everything, then the step fails: the whole sign-up must roll back.
      setSignupStarterImporter(async (ctx, input, db) => {
        await importCodersCafeData(ctx, input, db);
        throw new Error("simulated failure after the data was written");
      });
      const err = await completeOwnerSignup(prisma, { token: p.token, password: GOOD, starterData: true }).catch((e) => e);
      expect(err).toBeInstanceOf(SignupStarterDataError);
      expect(err).toMatchObject({ status: 503, message: SIGNUP_STARTER_FAILED_MESSAGE });
      expect(await prisma.organization.count({ where: { name: p.organizationName } })).toBe(0);
      expect(await prisma.user.count({ where: { email: p.email } })).toBe(0);
      expect(await orphans()).toEqual(none);
      expect(await checkOwnerSignup(prisma, { token: p.token })).toMatchObject({ state: "ready" });
      expect(jar.size).toBe(0);

      // Over HTTP the page gets the explanation (not a generic error, not a success) and no session.
      const failed = await completeRoute(req("complete", { token: p.token, password: GOOD, starterData: true }));
      expect(failed.status).toBe(503);
      expect((await failed.json()).error).toMatchObject({ code: "SignupStarterDataError", message: SIGNUP_STARTER_FAILED_MESSAGE });
      expect(jar.size).toBe(0);

      // An incomplete opening stock is a failure too (never reported as success).
      setSignupStarterImporter(async (ctx, input, db) => {
        const r = await importCodersCafeData(ctx, input, db);
        r.report.records.openingStock.failed.push("Milk 5 L: simulated");
        return r;
      });
      await expect(completeOwnerSignup(prisma, { token: p.token, password: GOOD, starterData: true })).rejects.toBeInstanceOf(SignupStarterDataError);
      expect(await prisma.organization.count({ where: { name: p.organizationName } })).toBe(0);
      expect(await orphans()).toEqual(none);

      setSignupStarterImporter(null);
      const ok = await completeRoute(req("complete", { token: p.token, password: GOOD, starterData: true }));
      expect(ok.status).toBe(201);
      expect((await ok.json()).data).toMatchObject({ next: "/dashboard", starter: { menuItems: 149, tablesCreated: STARTER_TABLE_CODES } });
      expect(jar.size).toBe(1);
      const orgs = await prisma.organization.findMany({ where: { name: p.organizationName }, select: { id: true } });
      expect(orgs).toHaveLength(1);
      expect((await contents(orgs[0].id)).menuItems).toBe(149);
    },
    LONG,
  );

  it(
    "a repeated or simultaneous completion never duplicates the data, and the importer's own guard still holds",
    async () => {
      const p = await pending("twice");
      const both = await Promise.allSettled([
        completeOwnerSignup(prisma, { token: p.token, password: GOOD, starterData: true }),
        completeOwnerSignup(prisma, { token: p.token, password: GOOD, starterData: true }),
      ]);
      expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const orgs = await prisma.organization.findMany({ where: { name: p.organizationName }, select: { id: true } });
      expect(orgs).toHaveLength(1);
      const org = orgs[0].id;
      const once = await contents(org);
      expect(once.menuItems).toBe(149);

      // Retrying the used link: refused, nothing added.
      await expect(completeOwnerSignup(prisma, { token: p.token, password: GOOD, starterData: true })).rejects.toMatchObject({ details: { state: "used" } });
      // Running the shared importer again on that workspace (as Desktop's Menu screen would): it creates nothing.
      const owner = await prisma.user.findUniqueOrThrow({ where: { email: p.email } });
      const outlet = await prisma.outlet.findFirstOrThrow({ where: { organizationId: org } });
      const again = await importCodersCafeData(await buildAccessContext(prisma, owner.id), { outletId: outlet.id }, prisma);
      expect(again.imported).toBe(false);
      expect(await contents(org)).toEqual(once);
    },
    LONG,
  );
});

describe("the link page over HTTP", () => {
  it("reports whether the choice is offered", async () => {
    const p = await pending("http");
    expect((await (await checkRoute(req("check", { token: p.token }))).json()).data).toMatchObject({ state: "ready", starterDataOffered: true });
    process.env.RESTORA_SIGNUP_STARTER_DATA = "false";
    expect((await (await checkRoute(req("check", { token: p.token }))).json()).data).toMatchObject({ state: "ready", starterDataOffered: false });
  });
});
