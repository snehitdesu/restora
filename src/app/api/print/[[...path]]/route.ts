import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter, outletQuery } from "@/server/api/router";
import { RATE_POLICIES } from "@/server/api/rateLimit";
import { createPrinter, kickCashDrawer, listPrinters, listPrintJobs, printA4Receipt, printDaySummary, printerStatus, printKot, printPaymentAck, printReceipt, retryPrintJob, testPrint, updatePrinter, printCapabilities } from "@/server/services/printing";
import { listTemplates, listTemplateVersions, saveTemplate } from "@/server/services/receiptTemplates";
import { skipCounterInvoiceNumber } from "@/server/services/offlineOrders";
import { assertPrintStationsEnabled, createPrintStation, listPrintStations, revokePrintStation, setStationOffline } from "@/server/services/printStations";

export const runtime = "nodejs";

// Printers, print jobs and the cash drawer. Printing never changes an order / payment / drawer record.
export const { GET, POST, PATCH } = createRouter([
  { method: "GET", path: "printers", permission: ["outlet.manage", "order.view", "kot.view"], handler: ({ ctx, query }) => listPrinters(prisma, ctx, outletQuery.parse(query).outletId) },
  { method: "POST", path: "printers", permission: "outlet.manage", reauth: "settings.manage", handler: ({ ctx, body }) => createPrinter(ctx, body as never) },
  { method: "PATCH", path: "printers/:id", permission: "outlet.manage", reauth: "settings.manage", handler: ({ ctx, params, body }) => updatePrinter(ctx, params.id, body as never) },
  { method: "POST", path: "printers/:id/test", permission: "outlet.manage", rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, params }) => testPrint(ctx, params.id) },
  { method: "GET", path: "printers/:id/status", permission: ["outlet.manage", "order.view"], rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, params }) => printerStatus(ctx, params.id) },
  // Print stations (Option A, cloud-hosted restaurants): a counter PC's credential to print one outlet's jobs.
  // Which Windows printers this server can use (the printer form offers them accordingly).
  { method: "GET", path: "capabilities", permission: ["outlet.manage", "order.view", "kot.view"], handler: ({ ctx, query }) => printCapabilities(prisma, ctx, outletQuery.parse(query).outletId) },
  { method: "GET", path: "stations", permission: "org.manage", handler: ({ ctx, query }) => listPrintStations(prisma, ctx, query) },
  { method: "POST", path: "stations", permission: "org.manage", reauth: "settings.manage", handler: ({ ctx, body }) => { assertPrintStationsEnabled(); return createPrintStation(ctx, body); } },
  { method: "POST", path: "stations/:id/revoke", permission: "org.manage", reauth: "settings.manage", handler: ({ ctx, params }) => revokePrintStation(ctx, params.id) },
  // rc.10 offline billing: turn it on/off for a counter and choose its invoice series (CT1, ...).
  { method: "POST", path: "stations/:id/skip-invoice", permission: "org.manage", reauth: "settings.manage", handler: ({ ctx, params, body }) => skipCounterInvoiceNumber(ctx, params.id, body) },
  { method: "POST", path: "stations/:id/offline", permission: "org.manage", reauth: "settings.manage", handler: ({ ctx, params, body }) => { assertPrintStationsEnabled(); return setStationOffline(ctx, params.id, body); } },
  { method: "GET", path: "jobs", permission: ["outlet.manage", "order.view"], handler: ({ ctx, query }) => listPrintJobs(prisma, ctx, query as never) },
  { method: "POST", path: "jobs/:id/retry", permission: ["outlet.manage", "order.view", "payment.take"], rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, params }) => retryPrintJob(ctx, params.id) },
  { method: "POST", path: "orders/:id/receipt", permission: "order.view", handler: ({ ctx, params, body }) => printReceipt(ctx, params.id, body as never) },
  // Day sales summary on the receipt printer (Owner 2026-11-22). reports.view at the outlet (daySalesSummary).
  { method: "POST", path: "reports/day-summary", permission: "reports.view", rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, body }) => printDaySummary(ctx, (body ?? {}) as never) },
  // The A4 bill / receipt as a self-contained page for the browser's print dialog (never a thermal printer).
  { method: "GET", path: "orders/:id/a4", permission: "order.view", handler: ({ ctx, params }) => printA4Receipt(ctx, params.id) },
  // Bill and receipt templates (V6 increment 8): Owner / Admin; saving a new version needs a fresh password confirmation.
  { method: "GET", path: "templates", permission: "settings.receipts", handler: ({ ctx, query }) => listTemplates(prisma, ctx, outletQuery.parse(query).outletId) },
  { method: "GET", path: "templates/versions", permission: "settings.receipts", handler: ({ ctx, query }) => listTemplateVersions(prisma, ctx, outletQuery.parse(query).outletId, query.format) },
  { method: "POST", path: "templates", permission: "settings.receipts", reauth: "settings.manage", handler: ({ ctx, body }) => saveTemplate(ctx, body as never) },
  // One payment towards a bill (a share or a part payment): an acknowledgment, never the bill or its invoice.
  { method: "POST", path: "payments/:id/acknowledgment", permission: "order.view", handler: ({ ctx, params, body }) => printPaymentAck(ctx, params.id, body as never) },
  { method: "POST", path: "kots/:id", permission: ["kot.view", "order.view"], handler: ({ ctx, params, body }) => printKot(ctx, params.id, body as never) },
  { method: "POST", path: "drawer/kick", permission: "payment.take", rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, body }) => kickCashDrawer(ctx, z.object({ outletId: z.string().min(1), reason: z.string().min(3).max(120) }).parse(body)) },
]);
