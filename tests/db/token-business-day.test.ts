/**
 * Token allocation and financial reporting cannot disagree about the business day (V6 increment 1 + token feature).
 * The token's business date (orderToken.assignOrderTokenTx) and the finance / day-close day of the same instant come
 * from the same outlet calendar, at 00:00 and at 04:00 outlets, across a scheduled change, on SQLite and PostgreSQL.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { runInTx } from "@/server/services/_workflow";
import { assignOrderTokenTx } from "@/server/services/orderToken";
import { outletBusinessDay, resolveDateFilters } from "@/server/services/businessDay";
import { createOutlet } from "@/server/services/masterData";

const RUN = Date.now().toString(36);
const ist = (date: string, hm: string) => new Date(`${date}T${hm}:00.000+05:30`);
let orgId: string, midnight: string, late: string, sys: AccessContext;

const issue = async (outletId: string, at: Date) => {
  const o = await prisma.order.create({ data: { organizationId: orgId, outletId, status: "OPEN", createdAt: at } });
  return (await runInTx(prisma, (tx) => assignOrderTokenTx(tx, o.id, at)))!;
};

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `TokDay ${RUN}` } })).id;
  midnight = (await createOutlet(systemContext(orgId), { code: `TM${RUN}`, name: "Midnight", timezone: "Asia/Kolkata" })).id;
  late = (await createOutlet(systemContext(orgId), { code: `TL${RUN}`, name: "Late", timezone: "Asia/Kolkata", businessDayStartsAt: "04:00" })).id;
  // Daily token series: this suite tests the daily series and its business-day reset, not token-range exhaustion (cyclic 1–30 is the default; tests/db/order-token-cyclic.test.ts).
  await prisma.outlet.updateMany({ where: { id: { in: [midnight, late] } }, data: { tokenMode: "DAILY" } });
  sys = systemContext(orgId, [midnight, late]);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("token date = finance business date", () => {
  it.each([
    ["00:00", "midnight", "2026-11-13"],
    ["01:30", "midnight", "2026-11-13"],
    ["03:59", "midnight", "2026-11-13"],
    ["04:00", "midnight", "2026-11-13"],
    ["00:00", "late", "2026-11-12"],
    ["01:30", "late", "2026-11-12"],
    ["03:59", "late", "2026-11-12"],
    ["04:00", "late", "2026-11-13"],
  ])("13 Nov %s at the %s outlet: token date %s, and the finance day of that instant is the same", async (hm, which, expected) => {
    const outletId = which === "late" ? late : midnight;
    const at = ist("2026-11-13", hm);
    const t = await issue(outletId, at);
    expect(t.tokenDate).toBe(expected);
    const day = await outletBusinessDay(prisma, sys, outletId, at);
    expect(day.date).toBe(t.tokenDate);
    // And a report for that business date includes the instant.
    const f = await resolveDateFilters(prisma, sys, { outletId, from: t.tokenDate, to: t.tokenDate });
    expect(Date.parse(f.from as string)).toBeLessThanOrEqual(at.getTime());
    expect(Date.parse(f.to as string)).toBeGreaterThanOrEqual(at.getTime());
  });

  it("tokens restart at 1 on the business day, not at midnight, at a 04:00 outlet", async () => {
    const a = await issue(late, ist("2026-11-20", "23:00"));
    const b = await issue(late, ist("2026-11-21", "02:00")); // same business day 20 Nov
    const c = await issue(late, ist("2026-11-21", "04:05")); // new business day 21 Nov
    expect([a.tokenDate, b.tokenDate, c.tokenDate]).toEqual(["2026-11-20", "2026-11-20", "2026-11-21"]);
    expect(b.tokenNo).toBe(a.tokenNo + 1);
    expect(c.tokenNo).toBe(1);
  });
});
