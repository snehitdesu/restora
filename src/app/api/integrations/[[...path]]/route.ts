import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter } from "@/server/api/router";
import { RATE_POLICIES } from "@/server/api/rateLimit";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { can } from "@/server/auth/rbac";
import { deploymentProviders, integrationAudit, listIntegrations, sendTestEmail, testConnection, upsertIntegration } from "@/server/services/integrations";
import { deliverMessage, listDeliveries, MESSAGE_TEMPLATES, sendBillEmail, sendOrderMessage } from "@/server/services/messaging";
import { billWhatsAppLink } from "@/server/services/billWhatsApp";
import { pushAggregatorStatus } from "@/server/services/aggregatorSync";
import { deliverItemAvailability } from "@/server/services/aggregatorMenu";
import { accountingBatch, exportAccounting } from "@/server/services/accounting";
import { getAccountingMapping, listAccountingSync, retryAccountingSync, saveAccountingMapping, STANDARD_LEDGERS, syncAccounting } from "@/server/services/accountingSync";
import { listSheetConflicts, resolveSheetConflict, runSheetsSync, SHEET_DATASETS } from "@/server/services/sheetsSync";

export const runtime = "nodejs";

// Integration management. Secrets are write-only: no response, audit row or error ever contains one.
export const { GET, POST } = createRouter([
  { method: "GET", path: "", permission: "integration.manage", handler: async ({ ctx }) => ({ connections: await listIntegrations(prisma, ctx), deployment: deploymentProviders() }) },
  { method: "POST", path: "", permission: "integration.manage", reauth: "settings.manage", handler: ({ ctx, body }) => upsertIntegration(ctx, body as never) },
  { method: "POST", path: ":id/test", permission: "integration.manage", rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, params }) => testConnection(ctx, params.id) },
  // A real test e-mail through an e-mail connection (the only proof that mail leaves).
  { method: "POST", path: ":id/test-email", permission: "integration.manage", rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, params, body }) => sendTestEmail(ctx, params.id, z.object({ to: z.string().max(254) }).strict().parse(body).to) },
  { method: "GET", path: "audit", permission: "integration.manage", handler: ({ ctx }) => integrationAudit(prisma, ctx) },
  { method: "GET", path: "deliveries", permission: "integration.manage", handler: ({ ctx, query }) => listDeliveries(prisma, ctx, query as never) },
  {
    method: "POST", path: "deliveries/:id/retry", permission: "integration.manage", rateLimit: RATE_POLICIES.integrationAction,
    handler: async ({ ctx, params }) => {
      if (!can(ctx, "integration.manage")) throw new ForbiddenError('Missing permission "integration.manage"');
      const d = await prisma.integrationDelivery.findUnique({ where: { id: params.id } });
      if (!d || d.organizationId !== ctx.organizationId) throw new NotFoundError("Delivery not found");
      if (d.status !== "FAILED") throw new ValidationError(`Only failed deliveries can be retried (this one is ${d.status})`);
      if (d.kind === "MESSAGE") return deliverMessage(ctx, d.id);
      if (d.kind === "AGGREGATOR_STATUS" && d.sourceId) return pushAggregatorStatus(ctx, d.sourceId, (JSON.parse(d.payload) as { status: "READY" }).status);
      if (d.kind === "AGGREGATOR_ITEM") return deliverItemAvailability(ctx, d.id);
      if (d.kind === "ACCOUNTING_SYNC") return retryAccountingSync(ctx, d.id);
      throw new ValidationError("This delivery cannot be retried");
    },
  },
  // The bill on WhatsApp: RESTORA builds the chat link, staff press Send on the restaurant's own WhatsApp.
  { method: "POST", path: "orders/:id/whatsapp-bill", permission: "order.view", rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, params, body }) => billWhatsAppLink(prisma, ctx, params.id, body) },
  // E-mail the bill to the guest (their address, or one they gave at the counter).
  { method: "POST", path: "orders/:id/email-bill", permission: "order.view", rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, params, body }) => sendBillEmail(ctx, params.id, z.object({ to: z.string().max(254).optional() }).strict().parse(body ?? {}).to) },
  // Customer message for one order (staff action; the provider must be connected).
  { method: "POST", path: "orders/:id/message", permission: "customer.view", rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, params, body }) => sendOrderMessage(ctx, params.id, z.object({ template: z.enum(MESSAGE_TEMPLATES) }).parse(body).template) },
  // Accounting: export what is new for the period (deterministic file), re-download a batch.
  { method: "POST", path: "accounting/export", permission: "export.run", rateLimit: RATE_POLICIES.export, handler: ({ ctx, body }) => exportAccounting(ctx, body as never) },
  { method: "GET", path: "accounting/batches/:id", permission: "export.run", handler: ({ ctx, params }) => accountingBatch(ctx, params.id) },
  // Accounting mapping: the books' own ledger / party names (and Zoho account ids). Saving changes every later export and sync.
  { method: "GET", path: "accounting/mapping", permission: "integration.manage", handler: async ({ ctx }) => ({ ...(await getAccountingMapping(prisma, ctx)), standardLedgers: STANDARD_LEDGERS }) },
  { method: "POST", path: "accounting/mapping", permission: "integration.manage", reauth: "settings.manage", handler: ({ ctx, body }) => saveAccountingMapping(ctx, body as never) },
  // Direct sync to Tally (gateway) / Zoho Books: one outbox row per voucher, sent once under its idempotency key.
  { method: "POST", path: "accounting/sync", permission: "integration.manage", rateLimit: RATE_POLICIES.export, handler: ({ ctx, body }) => syncAccounting(ctx, body as never) },
  { method: "GET", path: "accounting/sync", permission: "integration.manage", handler: ({ ctx, query }) => listAccountingSync(prisma, ctx, { status: query.status || undefined, take: query.take ? Number(query.take) : undefined }) },
  { method: "POST", path: "accounting/sync/:id/retry", permission: "integration.manage", rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, params }) => retryAccountingSync(ctx, params.id) },
  // Google Sheets: push snapshots / two-way materials, conflicts settled by a person.
  { method: "POST", path: "sheets/sync", permission: "integration.manage", rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, body }) => runSheetsSync(ctx, body as never) },
  { method: "GET", path: "sheets/conflicts", permission: "integration.manage", handler: async ({ ctx, query }) => ({ datasets: SHEET_DATASETS, conflicts: await listSheetConflicts(prisma, ctx, { status: query.status === "RESOLVED" ? "RESOLVED" : query.status === "OPEN" ? "OPEN" : undefined }) }) },
  { method: "POST", path: "sheets/conflicts/:id/resolve", permission: "integration.manage", rateLimit: RATE_POLICIES.integrationAction, handler: ({ ctx, params, body }) => resolveSheetConflict(ctx, params.id, z.object({ choice: z.enum(["RESTORA", "SHEET"]) }).parse(body).choice) },
]);
