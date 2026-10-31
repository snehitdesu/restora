/**
 * RESTORA Desktop edition, background side (lib/edition.ts, docs/archived-features.md):
 *
 *  - settlement still awards loyalty points (core), but no referral reward and no guest feedback link (Growth);
 *  - order-ready / availability changes are not pushed to ordering platforms (aggregators);
 *  - the worker does not ask banks about gateway payments (onlinePayments) and leaves platform deliveries as they are;
 *  - the daily jobs skip campaigns, feedback requests, offers and tiers, but still send booking messages;
 *  - the hosted edition runs every one of them, exactly as before.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// Runs the worker tick over every tenant in its database: its own fresh database keeps that cost independent of earlier files (tests/support/ownDatabase.ts).
await vi.hoisted(async () => { (await import("../support/ownDatabase")).useOwnSqliteDatabase(); });
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";

const spy = vi.hoisted(() => ({
  loyalty: vi.fn(async () => undefined),
  referral: vi.fn(async () => ({ rewarded: false })),
  feedback: vi.fn(async () => false),
  runFeedback: vi.fn(async () => ({ due: 0, sent: 0, skipped: 0, deferred: 0, expired: 0 })),
  campaigns: vi.fn(async () => ({ campaigns: 0, sent: 0, skipped: 0, deferred: 0, completed: 0 })),
  pushStatus: vi.fn(async () => null),
  pushItem: vi.fn(async () => undefined),
  deliverItem: vi.fn(async () => null),
  recheck: vi.fn(async () => ({ checked: 0, settled: 0, failed: 0, errors: 0 })),
}));
vi.mock("@/server/services/loyalty", async (orig) => ({ ...(await orig<object>()), awardOrderLoyaltyTx: spy.loyalty }));
vi.mock("@/server/services/referrals", async (orig) => ({ ...(await orig<object>()), rewardReferralTx: spy.referral }));
vi.mock("@/server/services/feedbackLoop", async (orig) => ({ ...(await orig<object>()), scheduleFeedbackRequestTx: spy.feedback, runFeedbackRequests: spy.runFeedback }));
vi.mock("@/server/services/campaigns", async (orig) => ({ ...(await orig<object>()), runCampaigns: spy.campaigns }));
vi.mock("@/server/services/aggregatorSync", async (orig) => ({ ...(await orig<object>()), pushAggregatorStatus: spy.pushStatus }));
vi.mock("@/server/services/aggregatorMenu", async (orig) => ({ ...(await orig<object>()), pushItemAvailability: spy.pushItem, deliverItemAvailability: spy.deliverItem }));
vi.mock("@/server/services/paymentRecovery", async (orig) => ({ ...(await orig<object>()), recheckPendingPayments: spy.recheck }));
vi.mock("@/server/services/messaging", async (orig) => ({ ...(await orig<object>()), queueOrderMessage: vi.fn(async () => undefined) }));
vi.mock("@/server/services/printing", async (orig) => ({ ...(await orig<object>()), autoPrintKots: vi.fn(async () => undefined), kickDrawerAfter: vi.fn(async () => undefined) }));

import { afterOrderPaidTx } from "@/server/services/growthHooks";
import { afterMenuAvailabilityChanged, afterOrderReady } from "@/server/services/integrationHooks";
import { runWorkerTick } from "@/server/ops/worker";
import { runGrowthJobs } from "@/server/services/lifecycle";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string;
const desktop = () => {
  vi.stubEnv("AHAROS_DESKTOP", "1");
  vi.stubEnv("AHAROS_DESKTOP_FEATURES", "");
};
const hosted = () => vi.stubEnv("AHAROS_DESKTOP", "0");

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Edition bg ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `EB${RUN}`, name: "Edition Background" } })).id;
});
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => { await prisma.$disconnect(); });

const ctx = () => systemContext(orgId, [outletId]);
const tx = () => prisma as never;
/** The spy calls made for one delivery id (the worker retries every due delivery, of every organization). */
const deliveryRetries = (deliveryId: string) => (spy.deliverItem.mock.calls as unknown[][]).filter(([, id]) => id === deliveryId);

describe.each([
  ["RESTORA Desktop", desktop, false],
  ["hosted", hosted, true],
] as const)("%s", (_name, edition, servesDeferred) => {
  beforeEach(edition);

  it(`a paid order: loyalty always; referral and feedback ${servesDeferred ? "too" : "never"}`, async () => {
    await afterOrderPaidTx(tx(), ctx(), "order-1");
    expect(spy.loyalty).toHaveBeenCalledTimes(1);
    expect(spy.referral).toHaveBeenCalledTimes(servesDeferred ? 1 : 0);
    expect(spy.feedback).toHaveBeenCalledTimes(servesDeferred ? 1 : 0);
  });

  it(`ordering platforms ${servesDeferred ? "are" : "are not"} told about ready orders and sold-out dishes`, async () => {
    await afterOrderReady(ctx(), "order-1");
    await afterMenuAvailabilityChanged(ctx(), { menuItemId: "item-1", outletId, changeKey: "k1" });
    expect(spy.pushStatus).toHaveBeenCalledTimes(servesDeferred ? 1 : 0);
    expect(spy.pushItem).toHaveBeenCalledTimes(servesDeferred ? 1 : 0);
  });

  it(`the worker ${servesDeferred ? "rechecks gateway payments and retries" : "skips gateway payments and leaves"} platform deliveries`, async () => {
    const due = new Date(Date.now() - 60_000);
    const d = await prisma.integrationDelivery.create({ data: { organizationId: orgId, outletId, kind: "AGGREGATOR_ITEM", provider: "mock", mode: "MOCK", idempotencyKey: `eb-${RUN}-${servesDeferred}`, payload: "{}", status: "FAILED", attempts: 1, nextAttemptAt: due } });
    await runWorkerTick(prisma, new Date(), { housekeeping: false });
    expect(spy.recheck).toHaveBeenCalledTimes(servesDeferred ? 1 : 0);
    // The sweep covers every organization's due deliveries, and other test files may leave due rows in a shared
    // PostgreSQL database. Count only this delivery's retries (deliverItemAvailability(ctx, deliveryId, db)).
    expect(deliveryRetries(d.id)).toHaveLength(servesDeferred ? 1 : 0);
    const after = await prisma.integrationDelivery.findUniqueOrThrow({ where: { id: d.id } });
    // The worker scans every due delivery, so drop this one before the other edition's run sees it.
    await prisma.integrationDelivery.delete({ where: { id: d.id } });
    if (servesDeferred) expect(after.nextAttemptAt).toBeNull(); // claimed for the retry
    else expect(after).toEqual(d); // untouched
  });

  it(`the daily jobs ${servesDeferred ? "run" : "skip"} campaigns and feedback requests; booking messages always run`, async () => {
    const r = await runGrowthJobs(prisma, new Date(), orgId);
    expect(spy.campaigns).toHaveBeenCalledTimes(servesDeferred ? 1 : 0);
    expect(spy.runFeedback).toHaveBeenCalledTimes(servesDeferred ? 1 : 0);
    expect(r.booking).toEqual({ confirmations: expect.any(Number), reminders: expect.any(Number) });
  });
});

describe("the worker's sweep retries each delivery under its own organization", () => {
  it("a due delivery of another organization is retried with that organization's context, never this one's", async () => {
    hosted();
    const otherOrgId = (await prisma.organization.create({ data: { name: `Edition bg other ${RUN}`, timezone: "Asia/Kolkata" } })).id;
    const otherOutletId = (await prisma.outlet.create({ data: { organizationId: otherOrgId, code: `EBO${RUN}`, name: "Edition Background Other" } })).id;
    const d = await prisma.integrationDelivery.create({ data: { organizationId: otherOrgId, outletId: otherOutletId, kind: "AGGREGATOR_ITEM", provider: "mock", mode: "MOCK", idempotencyKey: `eb-other-${RUN}`, payload: "{}", status: "FAILED", attempts: 1, nextAttemptAt: new Date(Date.now() - 60_000) } });
    await runWorkerTick(prisma, new Date(), { housekeeping: false });
    const calls = deliveryRetries(d.id);
    expect(calls).toHaveLength(1);
    expect((calls[0][0] as { organizationId: string }).organizationId).toBe(otherOrgId);
    await prisma.integrationDelivery.delete({ where: { id: d.id } });
  });
});
