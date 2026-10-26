/** Request-for-quotation routes over HTTP: Idempotency-Key, permissions, validation, and the CSV a person hands to a supplier. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/constants/auth";
import { prisma } from "@/server/db/client";
import { makeEnv, type Env } from "../domain/growthSupport";
import * as Procurement from "@/app/api/procurement/[[...path]]/route";
import { call, sessionFor } from "./routeSupport";

let env: Env;
const s: Record<string, string> = {};
let vendor: string, material: string;
const idem = (k: string) => ({ "idempotency-key": `${k}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` });

beforeAll(async () => {
  env = await makeEnv("Rfq");
  for (const r of ["STORE", "MANAGER", "CASHIER"]) s[r] = await sessionFor(env.orgId, r, env.outletA);
  s.foreign = await sessionFor((await prisma.organization.create({ data: { name: `Other ${Date.now()}` } })).id, "OWNER", null);
  vendor = (await prisma.vendor.create({ data: { organizationId: env.orgId, name: `Route Vendor ${Date.now()}`, status: "ACTIVE", active: true } })).id;
  const unit = await prisma.unit.create({ data: { organizationId: env.orgId, code: `kg-${Date.now()}`, name: "kg", kind: "WEIGHT" } });
  material = (await prisma.material.create({ data: { organizationId: env.orgId, sku: `RFQ-${Date.now()}`, name: "Route Paneer", baseUnitId: unit.id } })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

describe("/api/procurement/rfqs", () => {
  it("create needs the key and purchase.create; quote, award, purchase orders; the cashier and strangers are refused", async () => {
    const body = { outletId: env.outletA, lines: [{ materialId: material, qty: 4 }], vendorIds: [vendor] };
    expect((await call(Procurement, "POST", "rfqs", { session: s.STORE, body })).status).toBe(422);
    expect((await call(Procurement, "POST", "rfqs", { session: s.CASHIER, body, headers: idem("c") })).status).toBe(403);
    const created = await call(Procurement, "POST", "rfqs", { session: s.STORE, body, headers: idem("c") });
    expect(created.status).toBe(200);
    const id = created.json.data.rfq.id;
    expect((await call(Procurement, "GET", `rfqs/${id}`, { session: s.foreign })).status).toBe(404);
    expect((await call(Procurement, "GET", `rfqs?outletId=${env.outletA}`, { session: s.CASHIER })).status).toBe(403);
    expect((await call(Procurement, "POST", `rfqs/${id}/issue`, { session: s.STORE, body: {} })).json.data.status).toBe("ISSUED");
    const lineId = created.json.data.rfq.lines[0].id;
    expect((await call(Procurement, "POST", `rfqs/${id}/quotes`, { session: s.STORE, body: { vendorId: vendor, lines: [{ rfqLineId: lineId, qty: 4, unitPrice: -3 }] }, headers: idem("q") })).status).toBe(422);
    const quoted = await call(Procurement, "POST", `rfqs/${id}/quotes`, { session: s.STORE, body: { vendorId: vendor, lines: [{ rfqLineId: lineId, qty: 4, unitPrice: 320, taxPct: 5 }] }, headers: idem("q") });
    expect(quoted.status).toBe(200);
    const ql = quoted.json.data.quote.lines[0].id;
    expect((await call(Procurement, "POST", `rfqs/${id}/award`, { session: s.STORE, body: { awards: [{ quoteLineId: ql }] } })).status).toBe(403);
    expect((await call(Procurement, "POST", `rfqs/${id}/award`, { session: s.MANAGER, body: { awards: [{ quoteLineId: ql }] } })).json.data.status).toBe("AWARDED");
    const pos = await call(Procurement, "POST", `rfqs/${id}/purchase-orders`, { session: s.STORE, body: {} });
    expect(pos.json.data.purchaseOrders).toHaveLength(1);
    expect(pos.json.data.purchaseOrders[0]).toMatchObject({ status: "DRAFT", source: "RFQ", rfqId: id });
    expect((await call(Procurement, "POST", `rfqs/${id}/purchase-orders`, { session: s.STORE, body: {} })).json.data.replayed).toBe(true);
  });

  it("the export is a CSV attachment for one supplier and records nothing as shared", async () => {
    const created = await call(Procurement, "POST", "rfqs", { session: s.STORE, body: { outletId: env.outletA, title: "Export", lines: [{ materialId: material, qty: 2, specification: "Malai" }], vendorIds: [vendor] }, headers: idem("e") });
    const id = created.json.data.rfq.id;
    await call(Procurement, "POST", `rfqs/${id}/issue`, { session: s.STORE, body: {} });
    const req = new NextRequest(new URL(`http://localhost/api/x/rfqs/${id}/export?vendorId=${vendor}`), { method: "GET", headers: { host: "localhost", cookie: `${SESSION_COOKIE}=${s.STORE}` } });
    const res = await (Procurement as unknown as { GET: (r: NextRequest, c: unknown) => Promise<Response> }).GET(req, { params: Promise.resolve({ path: ["rfqs", id, "export"] }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/csv/);
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="RFQ-/);
    expect(await res.text()).toContain("Route Paneer");
    expect((await prisma.rfqSupplier.findFirstOrThrow({ where: { rfqId: id } })).status).toBe("INVITED");
  });
});
