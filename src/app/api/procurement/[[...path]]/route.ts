import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter } from "@/server/api/router";
import { IndentStatus, PurchaseOrderStatus } from "@/constants/enums";
import {
  createIndent, transitionIndent, createPurchaseOrder, transitionPurchaseOrder, reviewPurchaseOrder,
  createGRN, postGRN, createPurchaseBill, cancelPurchaseBill, payVendor, vendorDues,
} from "@/server/services/procurement";
import { computeReorder, raiseReorderPurchaseOrders, raiseReorderIndent } from "@/server/services/reorder";
import { listReplenishmentAlerts, evaluateReplenishmentNow, snoozeReplenishmentAlert, unsnoozeReplenishmentAlert } from "@/server/services/replenishmentAlerts";
import {
  listRfqs, getRfq, compareRfq, exportRfqCsv, createRfq, createRfqFromIndent, updateRfq, inviteRfqSuppliers, removeRfqSupplier, issueRfq,
  markRfqShared, markRfqDeclined, recordRfqQuote, awardRfq, convertRfqToPurchaseOrders, previewRfqConversion, cancelRfq,
} from "@/server/services/rfq";
import { getProcurementRules, saveProcurementRules } from "@/server/services/procurementRules";
import { can } from "@/server/auth/rbac";
import { ForbiddenError } from "@/server/db/scope";
import { procurementQueue } from "@/server/services/procurementQueue";
import { supplierPriceComparison } from "@/server/services/supplierPrices";
import { materialPriceHistory } from "@/server/services/inventoryInsights";
import { normalizeDates } from "@/server/services/reports";
import {
  listIndents, getIndent, listPurchaseOrders, getPurchaseOrder, listGRNs, getGRN, listPurchaseBills, getPurchaseBill, listVendorPayments,
} from "@/server/services/documentQueries";

export const runtime = "nodejs";

/** Idempotency-Key header: a retried create returns the original document. */
const idemKey = (req: { headers: Headers }) => req.headers.get("idempotency-key") ?? undefined;

export const { GET, POST } = createRouter([
  // reads (paginated, outlet-scoped)
  // One queue for purchase orders and indents together, with the approval tab (audit PP-04).
  // Approval rules (audit PP-07): readable by whoever buys or approves, changed by the owner (org.manage) after a password step-up.
  { method: "GET", path: "rules", handler: ({ ctx }) => {
    if (!can(ctx, "purchase.view") && !can(ctx, "purchase.approve")) throw new ForbiddenError('Missing permission "purchase.view"');
    return getProcurementRules(prisma, ctx.organizationId);
  } },
  { method: "POST", path: "rules", reauth: "settings.manage", handler: ({ ctx, body }) => saveProcurementRules(ctx, body as never) },
  { method: "GET", path: "queue", handler: ({ ctx, query }) => procurementQueue(prisma, ctx, query as never) },
  { method: "GET", path: "indents", handler: ({ ctx, query }) => listIndents(prisma, ctx, query) },
  { method: "GET", path: "indents/:id", handler: ({ ctx, params }) => getIndent(prisma, ctx, params.id) },
  { method: "GET", path: "purchase-orders", handler: ({ ctx, query }) => listPurchaseOrders(prisma, ctx, query) },
  { method: "GET", path: "purchase-orders/:id", handler: ({ ctx, params }) => getPurchaseOrder(prisma, ctx, params.id) },
  { method: "GET", path: "grns", handler: ({ ctx, query }) => listGRNs(prisma, ctx, query) },
  { method: "GET", path: "grns/:id", handler: ({ ctx, params }) => getGRN(prisma, ctx, params.id) },
  { method: "GET", path: "bills", handler: ({ ctx, query }) => listPurchaseBills(prisma, ctx, query) },
  { method: "GET", path: "bills/:id", handler: ({ ctx, params }) => getPurchaseBill(prisma, ctx, params.id) },
  { method: "GET", path: "vendor-payments", handler: ({ ctx, query }) => listVendorPayments(prisma, ctx, query) },
  // Reorder engine: live recommendations (purchase.view) and DRAFT documents from them (purchase.create, Idempotency-Key required).
  { method: "GET", path: "reorder", handler: ({ ctx, query }) => computeReorder(prisma, ctx, query) },
  // Replenishment alerts: what staff were told (purchase.view), snooze / check now (purchase.create).
  // Requests for quotation (purchase.view to read; the export is a file for a person to hand over: nothing is sent).
  { method: "GET", path: "rfqs", handler: ({ ctx, query }) => listRfqs(prisma, ctx, query) },
  { method: "GET", path: "rfqs/:id", handler: ({ ctx, params }) => getRfq(prisma, ctx, params.id) },
  { method: "GET", path: "rfqs/:id/compare", handler: ({ ctx, params }) => compareRfq(prisma, ctx, params.id) },
  // What converting will raise, per supplier, and how each quotation's freight / discount will be treated.
  { method: "GET", path: "rfqs/:id/conversion", handler: ({ ctx, params }) => previewRfqConversion(prisma, ctx, params.id) },
  {
    method: "GET", path: "rfqs/:id/export", handler: async ({ ctx, params, query }) => {
      const { csv, filename } = await exportRfqCsv(prisma, ctx, params.id, z.object({ vendorId: z.string().min(1).optional() }).parse(query).vendorId);
      return new Response(csv, { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" } });
    },
  },
  { method: "GET", path: "reorder/alerts", handler: ({ ctx, query }) => listReplenishmentAlerts(prisma, ctx, z.object({ outletId: z.string().min(1) }).parse(query).outletId) },
  // Supplier price board and a material's purchase price history (vendor pricing: purchase.view).
  { method: "GET", path: "supplier-prices", handler: ({ ctx, query }) => supplierPriceComparison(prisma, ctx, query as never) },
  { method: "GET", path: "price-history", handler: async ({ ctx, query }) => materialPriceHistory(prisma, ctx, (await normalizeDates(prisma, ctx, query)) as never) },
  // commands
  { method: "POST", path: "indents", handler: ({ ctx, body }) => createIndent(ctx, body as never) },
  { method: "POST", path: "indents/:id/transition", handler: ({ ctx, params, body }) => transitionIndent(ctx, params.id, z.object({ to: IndentStatus.zod }).parse(body).to) },
  { method: "POST", path: "purchase-orders", handler: ({ ctx, body, req }) => createPurchaseOrder(ctx, body as never, undefined, idemKey(req)) },
  { method: "POST", path: "reorder/purchase-orders", handler: ({ ctx, body, req }) => raiseReorderPurchaseOrders(ctx, body, idemKey(req)) },
  { method: "POST", path: "reorder/indents", handler: ({ ctx, body, req }) => raiseReorderIndent(ctx, body, idemKey(req)) },
  // RFQ commands: create / edit / invite / issue / share / quotes (purchase.create); award (purchase.approve); POs (purchase.create).
  { method: "POST", path: "rfqs", handler: ({ ctx, body, req }) => createRfq(ctx, body as never, idemKey(req)) },
  { method: "POST", path: "rfqs/from-indent/:indentId", handler: ({ ctx, params, body, req }) => createRfqFromIndent(ctx, params.indentId, body as never, idemKey(req)) },
  { method: "POST", path: "rfqs/:id/update", handler: ({ ctx, params, body }) => updateRfq(ctx, params.id, body as never) },
  { method: "POST", path: "rfqs/:id/invite", handler: ({ ctx, params, body }) => inviteRfqSuppliers(ctx, params.id, body as never) },
  { method: "POST", path: "rfqs/:id/issue", handler: ({ ctx, params, body }) => issueRfq(ctx, params.id, (body ?? {}) as never) },
  { method: "POST", path: "rfqs/:id/quotes", handler: ({ ctx, params, body, req }) => recordRfqQuote(ctx, params.id, body as never, idemKey(req)) },
  { method: "POST", path: "rfqs/:id/award", handler: ({ ctx, params, body }) => awardRfq(ctx, params.id, body as never) },
  { method: "POST", path: "rfqs/:id/purchase-orders", handler: ({ ctx, params, body }) => convertRfqToPurchaseOrders(ctx, params.id, (body ?? {}) as never) },
  { method: "POST", path: "rfqs/:id/cancel", handler: ({ ctx, params, body }) => cancelRfq(ctx, params.id, body as never) },
  { method: "POST", path: "rfqs/:id/suppliers/:vendorId/remove", handler: ({ ctx, params }) => removeRfqSupplier(ctx, params.id, params.vendorId) },
  { method: "POST", path: "rfqs/:id/suppliers/:vendorId/shared", handler: ({ ctx, params, body }) => markRfqShared(ctx, params.id, params.vendorId, body as never) },
  { method: "POST", path: "rfqs/:id/suppliers/:vendorId/declined", handler: ({ ctx, params, body }) => markRfqDeclined(ctx, params.id, params.vendorId, (body ?? {}) as never) },
  { method: "POST", path: "reorder/alerts/evaluate", handler: ({ ctx, body }) => evaluateReplenishmentNow(ctx, z.object({ outletId: z.string().min(1) }).parse(body).outletId) },
  { method: "POST", path: "reorder/alerts/:id/snooze", handler: ({ ctx, params, body }) => snoozeReplenishmentAlert(ctx, params.id, body as never) },
  { method: "POST", path: "reorder/alerts/:id/unsnooze", handler: ({ ctx, params }) => unsnoozeReplenishmentAlert(ctx, params.id) },
  // Line-by-line review before approval: change a quantity, take a line off, put one back (audit PP-06).
  { method: "POST", path: "purchase-orders/:id/review", handler: ({ ctx, params, body }) => reviewPurchaseOrder(ctx, params.id, body as never) },
  { method: "POST", path: "purchase-orders/:id/transition", handler: ({ ctx, params, body }) => transitionPurchaseOrder(ctx, params.id, z.object({ to: PurchaseOrderStatus.zod }).parse(body).to) },
  { method: "POST", path: "grns", handler: ({ ctx, body, req }) => createGRN(ctx, body as never, undefined, idemKey(req)) },
  { method: "POST", path: "grns/:id/post", handler: ({ ctx, params }) => postGRN(ctx, params.id) },
  { method: "POST", path: "bills", handler: ({ ctx, body, req }) => createPurchaseBill(ctx, body as never, undefined, idemKey(req)) },
  { method: "POST", path: "bills/:id/cancel", reauth: "finance.void", handler: ({ ctx, params }) => cancelPurchaseBill(ctx, params.id) },
  { method: "POST", path: "vendor-payments", handler: ({ ctx, body, req }) => payVendor(ctx, { ...(body as object), ...(idemKey(req) ? { idempotencyKey: idemKey(req) } : {}) } as never) },
  {
    method: "GET", path: "vendor-dues",
    handler: ({ ctx, query }) => vendorDues(prisma, ctx, z.object({ outletId: z.string().optional(), vendorId: z.string().optional(), asOf: z.coerce.date().optional() }).parse(query)),
  },
]);
