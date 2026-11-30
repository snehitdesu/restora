import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter, outletQuery } from "@/server/api/router";
import {
  listExpenses, createExpense, voidExpense, expensesByCategory, listExpenseCategories, createExpenseCategory, setExpenseCategoryActive,
  recordPettyCash, pettyCashBalance, openCashDrawer, closeCashDrawer, recordDrawerMovement,
  computeDailyExpected, saveDailyReconciliation, completeDailyReconciliation, dailyClosing, computePnL, vendorDues,
} from "@/server/services/finance";
import {
  runPOSReconciliation, runPaymentReconciliation, runPaymentReconciliationFromFile, runAggregatorReconciliation, runVendorPaymentReconciliation, listReconciliations, getReconciliation,
  type ReconciliationKind,
} from "@/server/services/reconciliation";
import { listPayments, listRefunds, listPettyCash, listDrawerSessions } from "@/server/services/adminQueries";
import { resolveProvider } from "@/server/services/webhooks";
import { businessDateInput, resolveDateFilters } from "@/server/services/businessDay";
import type { POSProvider } from "@/integrations/pos";
import type { PaymentProvider } from "@/integrations/payment";

import { vendorAging, vendorStatement, reverseVendorPayment } from "@/server/services/vendorFinance";
import { aggregatorMargin, createAggregatorCharge, importAggregatorStatement, listAggregators, listAggregatorCharges, listAggregatorStatements, outstandingAggregatorOrders, reconcileAggregatorStatement, reviewAggregatorStatement, saveAggregator, voidAggregatorCharge } from "@/server/services/aggregatorFinance";
import { RATE_POLICIES } from "@/server/api/rateLimit";
import { getMoneyDesk, declareSales, recordBankDeposit, voidBankDeposit, closeDay, reopenDay, listDayCloses } from "@/server/services/moneyDesk";
import { listInvoices, taxSummary } from "@/server/services/invoicing";
import { authorizedOutletIds } from "@/server/services/analytics";

import { runAfterCommit } from "@/server/services/afterCommit";
import type { AccessContext } from "@/server/db/scope";

const cashMoved = (ctx: AccessContext, outletId: string, reason: string) =>
  runAfterCommit("cash-movement", async () => (await import("@/server/services/integrationHooks")).afterCashMovement(ctx, outletId, reason));

export const runtime = "nodejs";

/** Idempotency-Key header: a retried submission returns the original record. */
const idemKey = (req: { headers: Headers }) => req.headers.get("idempotency-key") ?? undefined;

const range = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() });
const day = outletQuery.extend({ businessDate: businessDateInput });
const runBody = z.object({ outletId: z.string(), businessDate: businessDateInput, finalize: z.boolean().default(false) });
const kind = z.enum(["PAYMENTS", "POS", "GATEWAY", "AGGREGATOR", "VENDOR", "SALES"]);

export const { GET, POST } = createRouter([
  // payments / refunds / petty cash / drawer (read-only lists)
  { method: "GET", path: "payments", permission: "finance.view", handler: ({ ctx, query }) => listPayments(prisma, ctx, query) },
  { method: "GET", path: "refunds", permission: "finance.view", handler: ({ ctx, query }) => listRefunds(prisma, ctx, query) },
  { method: "GET", path: "petty-cash", permission: ["finance.petty_cash", "finance.view"], handler: ({ ctx, query }) => listPettyCash(prisma, ctx, query as never) },
  // The till (payment.take) sees the outlet's open drawer and its own sessions; finance.view sees every session.
  { method: "GET", path: "drawer", permission: ["finance.view", "payment.take"], handler: ({ ctx, query }) => listDrawerSessions(prisma, ctx, query as never) },
  // expenses + petty cash
  { method: "GET", path: "expenses", permission: "finance.view", handler: ({ ctx, query }) => listExpenses(prisma, ctx, outletQuery.merge(range).extend({ category: z.string().optional(), take: z.coerce.number().int().positive().max(500).optional(), skip: z.coerce.number().int().min(0).optional(), includeVoided: z.enum(["true", "false"]).optional().transform((v) => v === "true") }).parse(query)) },
  { method: "POST", path: "expenses", permission: "expense.manage", handler: ({ ctx, body, req }) => createExpense(ctx, body as never, undefined, idemKey(req)) },
  { method: "POST", path: "expenses/:id/void", permission: "expense.manage", reauth: "finance.void", handler: ({ ctx, params, body }) => voidExpense(ctx, params.id, z.object({ reason: z.string() }).parse(body).reason) },
  { method: "GET", path: "expense-categories", permission: "finance.view", handler: ({ ctx, query }) => listExpenseCategories(prisma, ctx, { includeInactive: query.includeInactive === "true" }) },
  { method: "POST", path: "expense-categories", permission: "expense.configure", handler: ({ ctx, body }) => createExpenseCategory(ctx, body as never) },
  { method: "POST", path: "expense-categories/:id/active", permission: "expense.configure", handler: ({ ctx, params, body }) => setExpenseCategoryActive(ctx, params.id, z.object({ active: z.boolean() }).parse(body).active) },
  { method: "GET", path: "expenses/by-category", permission: "finance.view", handler: ({ ctx, query }) => expensesByCategory(prisma, ctx, outletQuery.merge(range).parse(query)) },
  { method: "POST", path: "petty-cash", permission: "finance.petty_cash", handler: ({ ctx, body, req }) => recordPettyCash(ctx, body as never, undefined, idemKey(req)) },
  { method: "GET", path: "petty-cash/balance", permission: "finance.view", handler: async ({ ctx, query }) => ({ balance: await pettyCashBalance(prisma, ctx, outletQuery.parse(query).outletId) }) },
  // cash drawer
  // A configured cash drawer opens after the movement is committed (hardware never affects the money records).
  { method: "POST", path: "drawer/open", permission: "payment.take", handler: ({ ctx, body }) => openCashDrawer(ctx, body as never).then((s) => { cashMoved(ctx, s.outletId, "Drawer opened"); return s; }) },
  { method: "POST", path: "drawer/:id/close", permission: "payment.take", handler: ({ ctx, params, body }) => closeCashDrawer(ctx, params.id, z.object({ closingCount: z.number().nonnegative() }).parse(body).closingCount) },
  { method: "POST", path: "drawer/:id/movements", permission: "payment.take", handler: ({ ctx, params, body, req }) => recordDrawerMovement(ctx, params.id, body as never, undefined, idemKey(req)).then((m) => { if (!(m as { replayed?: boolean }).replayed) cashMoved(ctx, (m as { outletId: string }).outletId, "Cash in / out"); return m; }) },
  // daily figures
  { method: "GET", path: "daily-expected", permission: "finance.reconcile", handler: ({ ctx, query }) => { const q = day.parse(query); return computeDailyExpected(prisma, ctx, q.outletId, q.businessDate); } },
  { method: "GET", path: "closing", permission: "finance.view", handler: ({ ctx, query }) => { const q = day.parse(query); return dailyClosing(prisma, ctx, q.outletId, q.businessDate); } },
  { method: "GET", path: "pnl", permission: "finance.view", handler: async ({ ctx, query }) => computePnL(prisma, ctx, range.extend({ outletId: z.string().optional() }).parse(await resolveDateFilters(prisma, ctx, query))) },
  { method: "GET", path: "vendor-dues", permission: "finance.view", handler: ({ ctx, query }) => vendorDues(prisma, ctx, z.object({ outletId: z.string().optional(), vendorId: z.string().optional(), asOf: z.coerce.date().optional() }).parse(query)) },
  { method: "GET", path: "vendor-aging", permission: "finance.view", handler: ({ ctx, query }) => vendorAging(prisma, ctx, z.object({ outletId: z.string().optional(), vendorId: z.string().optional(), asOf: z.coerce.date().optional() }).parse(query)) },
  { method: "GET", path: "vendor-statement", permission: "finance.view", handler: ({ ctx, query }) => vendorStatement(prisma, ctx, query as never) },
  { method: "POST", path: "vendor-payments/:id/reverse", permission: "vendor.pay", reauth: "finance.void", handler: ({ ctx, params, body }) => reverseVendorPayment(ctx, params.id, z.object({ reason: z.string() }).parse(body).reason) },
  // money desk (proposal module 06): declared vs POS vs bank, deposits, day close
  { method: "GET", path: "money-desk", permission: "finance.view", handler: ({ ctx, query }) => getMoneyDesk(prisma, ctx, query as never) },
  { method: "GET", path: "money-desk/closes", permission: "finance.view", handler: ({ ctx, query }) => listDayCloses(prisma, ctx, query as never) },
  { method: "POST", path: "money-desk/declare", permission: "finance.reconcile", handler: ({ ctx, body }) => declareSales(ctx, body as never) },
  { method: "POST", path: "money-desk/deposits", permission: "finance.reconcile", handler: ({ ctx, body, req }) => recordBankDeposit(ctx, body as never, idemKey(req)) },
  { method: "POST", path: "money-desk/deposits/:id/void", permission: "finance.reconcile", reauth: "finance.void", handler: ({ ctx, params, body }) => voidBankDeposit(ctx, params.id, z.object({ reason: z.string() }).parse(body).reason) },
  { method: "POST", path: "money-desk/close", permission: "finance.reconcile", handler: ({ ctx, body }) => closeDay(ctx, body as never) },
  { method: "POST", path: "money-desk/reopen", permission: "finance.reconcile", reauth: "finance.reopen", handler: ({ ctx, body }) => reopenDay(ctx, body as never) },
  // aggregator control room (proposal p. 9 and p. 17): payout statements, shortfalls, penalty / ad-spend charges, net margin
  { method: "GET", path: "aggregators", permission: "finance.view", feature: "aggregators", handler: ({ ctx }) => listAggregators(prisma, ctx) },
  { method: "POST", path: "aggregators", permission: "integration.manage", feature: "aggregators", reauth: "settings.manage", handler: ({ ctx, body }) => saveAggregator(ctx, body as never) },
  { method: "POST", path: "aggregators/statements", permission: "finance.reconcile", feature: "aggregators", rateLimit: RATE_POLICIES.export, handler: ({ ctx, body }) => importAggregatorStatement(ctx, body as never) },
  { method: "GET", path: "aggregators/statements", permission: "finance.view", feature: "aggregators", handler: ({ ctx, query }) => listAggregatorStatements(prisma, ctx, z.object({ outletId: z.string().min(1), aggregatorId: z.string().optional() }).parse(query)) },
  { method: "GET", path: "aggregators/reconcile", permission: "finance.view", feature: "aggregators", handler: ({ ctx, query }) => reconcileAggregatorStatement(prisma, ctx, query as never) },
  { method: "POST", path: "aggregators/review", permission: "finance.reconcile", feature: "aggregators", handler: ({ ctx, body }) => reviewAggregatorStatement(ctx, body as never) },
  { method: "GET", path: "aggregators/outstanding", permission: "finance.view", feature: "aggregators", handler: ({ ctx, query }) => outstandingAggregatorOrders(prisma, ctx, query as never) },
  { method: "GET", path: "aggregators/charges", permission: "finance.view", feature: "aggregators", handler: ({ ctx, query }) => listAggregatorCharges(prisma, ctx, z.object({ outletId: z.string().min(1), aggregatorId: z.string().optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional(), includeVoided: z.enum(["true", "false"]).optional().transform((v) => v === "true") }).parse(query)) },
  { method: "POST", path: "aggregators/charges", permission: "finance.reconcile", feature: "aggregators", handler: ({ ctx, body, req }) => createAggregatorCharge(ctx, body as never, idemKey(req)) },
  { method: "POST", path: "aggregators/charges/:id/void", permission: "finance.reconcile", feature: "aggregators", reauth: "finance.void", handler: ({ ctx, params, body }) => voidAggregatorCharge(ctx, params.id, z.object({ reason: z.string() }).parse(body).reason) },
  { method: "GET", path: "aggregators/margin", permission: "reports.view", feature: "aggregators", handler: ({ ctx, query }) => aggregatorMargin(prisma, ctx, query as never) },
  // invoices / tax
  { method: "GET", path: "invoices", permission: "finance.view", handler: ({ ctx, query }) => listInvoices(prisma, ctx, query as never) },
  { method: "GET", path: "tax-summary", permission: "finance.view", handler: async ({ ctx, query }) => {
    // Statutory period: a tax invoice is dated by the local calendar, never by the operational business day, so date-only
    // from / to are whole calendar days in the outlet's (or organization's) zone ("calendar" mode). Before V6 they were
    // read as UTC midnight (05:30 IST).
    const q = range.extend({ outletId: z.string().optional() }).parse(await resolveDateFilters(prisma, ctx, query, "calendar"));
    return taxSummary(prisma, ctx, { outletIds: authorizedOutletIds(ctx, { outletId: q.outletId }, "finance.view"), from: q.from, to: q.to }); } },
  // reconciliation
  { method: "GET", path: "reconciliations", permission: "finance.view", handler: ({ ctx, query }) => listReconciliations(prisma, ctx, outletQuery.extend({ kind: kind.optional(), take: z.coerce.number().int().positive().max(200).optional(), cursor: z.string().optional() }).parse(query)) },
  { method: "GET", path: "reconciliations/one", permission: "finance.view", handler: ({ ctx, query }) => getReconciliation(prisma, ctx, day.extend({ kind }).parse(query) as { outletId: string; businessDate: string | Date; kind: ReconciliationKind }) },
  { method: "POST", path: "reconciliations/daily", permission: "finance.reconcile", handler: ({ ctx, body }) => saveDailyReconciliation(ctx, body as never) },
  { method: "POST", path: "reconciliations/:id/complete", permission: "finance.reconcile", handler: ({ ctx, params }) => completeDailyReconciliation(ctx, params.id) },
  {
    // Against a third-party POS / an online gateway / a platform statement: deferred in RESTORA Desktop (lib/edition.ts).
    method: "POST", path: "reconciliations/pos", permission: "finance.reconcile", feature: "aggregators",
    handler: async ({ ctx, body }) => {
      const b = runBody.extend({ provider: z.string().default("mock"), autoImport: z.boolean().default(false) }).parse(body);
      return runPOSReconciliation(ctx, { ...b, provider: resolveProvider("POS", b.provider) as POSProvider });
    },
  },
  {
    method: "POST", path: "reconciliations/gateway", permission: "finance.reconcile", feature: "onlinePayments",
    handler: async ({ ctx, body }) => {
      const b = runBody.extend({ provider: z.string().default("mock") }).parse(body);
      return runPaymentReconciliation(ctx, { ...b, provider: resolveProvider("PAYMENT", b.provider) as PaymentProvider });
    },
  },
  // The gateway's own downloaded report (CSV), for when the gateway's API is not connected.
  {
    method: "POST", path: "reconciliations/gateway-file", permission: "finance.reconcile",
    handler: ({ ctx, body }) => runPaymentReconciliationFromFile(ctx, runBody.extend({ providerName: z.enum(["razorpay"]).default("razorpay"), csv: z.string().min(1).max(2_000_000) }).parse(body)),
  },
  { method: "POST", path: "reconciliations/aggregator", permission: "finance.reconcile", feature: "aggregators", handler: ({ ctx, body }) => runAggregatorReconciliation(ctx, runBody.extend({ aggregatorId: z.string() }).parse(body)) },
  { method: "POST", path: "reconciliations/vendor", permission: "finance.reconcile", handler: ({ ctx, body }) => runVendorPaymentReconciliation(ctx, runBody.parse(body)) },
]);
