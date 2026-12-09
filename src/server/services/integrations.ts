/**
 * Integration connections (Phase 7 integration management, built on the H4
 * webhook tenant binding).
 *
 * A connection binds one provider account to this organization (and, for POS /
 * aggregator orders, one outlet) and holds its configuration:
 *  - externalRef: the provider's id for the tenant's account (webhook binding);
 *  - webhook signing secret and API credentials: AES-256-GCM encrypted,
 *    WRITE-ONLY — never returned, never audited, never logged;
 *  - mode: SANDBOX / LIVE as declared by the operator. Mock providers are
 *    always shown as MOCK whatever is declared;
 *  - config: non-secret JSON (e.g. which customer messages are enabled);
 *  - health: last check / success / failure (secret-free message).
 *
 * Managing connections needs `integration.manage` (OWNER / ADMIN / AREA_MANAGER).
 */
import { isDemoOrganization } from "@/server/services/demo";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, ConflictError, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { currentEdition, isFeatureEnabled } from "@/server/config/edition";
import { writeAudit } from "@/server/audit/log";
import { decryptSecret, encryptSecret } from "@/server/integrations/secrets";
import { CHECKOUT_PROVIDERS, getCheckoutProvider, razorpayCredentialsSchema, SBI_UPI_UNAVAILABLE } from "@/integrations/payment";
import { testPaymentConnection } from "@/server/services/paymentRouting";
import { livePaymentsStatus } from "@/server/config/livePayments";
import { getAggregatorProvider } from "@/integrations/aggregator";
import { getPOSProvider } from "@/integrations/pos";
import { twilioCredentialsSchema, TwilioMessagingProvider, resendCredentialsSchema, ResendEmailProvider, smtpCredentialsSchema, SmtpEmailProvider, MockMessagingProvider, type MessageChannel, type MessagingProvider } from "@/integrations/messaging";
import { WHATSAPP_CLOUD, WhatsAppCloudProvider, whatsAppCloudCredentialsSchema } from "@/integrations/messaging/whatsappCloud";
import { safeMessage } from "@/integrations/http";
import { mockProvidersAllowed } from "@/integrations/policy";
import { ACCOUNTING_FILE_PROVIDERS, ACCOUNTING_SYNC_PROVIDERS, isSyncProvider, validateSyncConnection } from "@/server/integrations/accountingConfig";
import { validateSheetsConnection } from "@/server/integrations/sheetsConfig";
import type { IntegrationMode } from "@/integrations/payment/types";

export const INTEGRATION_KINDS = ["POS", "PAYMENT", "AGGREGATOR", "MESSAGING", "ACCOUNTING", "SHEETS"] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];
/** Kinds whose inbound webhooks are bound through externalRef. */
const WEBHOOK_KINDS = new Set<IntegrationKind>(["POS", "PAYMENT", "AGGREGATOR"]);

/** Providers that never leave the process — always displayed as MOCK. */
export const MOCK_PROVIDERS = new Set(["mock"]);

/** Per-template opt-in for customer messages (default: nothing is sent). */
export const messagingConfigSchema = z.object({
  /** Channel of order messages (confirmed / ready / paid); other messages name their own channel. */
  channel: z.enum(["SMS", "WHATSAPP"]).default("SMS"),
  templates: z.object({ ORDER_CONFIRMED: z.boolean().default(false), ORDER_READY: z.boolean().default(false), PAYMENT_RECEIVED: z.boolean().default(false) }).prefault({}),
  /** E-mail connections: e-mail the guest their bill when it is paid (Owner, 2026-11-19). Off unless ticked. */
  emailBill: z.boolean().default(false),
}).strict();
export type MessagingConfig = z.output<typeof messagingConfigSchema>;

const upsertSchema = z.object({
  kind: z.enum(INTEGRATION_KINDS),
  provider: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{1,40}$/),
  outletId: z.string().min(1).nullish(),
  externalRef: z.string().trim().min(1).max(120).nullish(),
  /** Write-only. Omit to keep the current secret; null clears it (falls back to the deployment secret). */
  webhookSecret: z.string().min(16).max(500).nullish(),
  /** Write-only provider API credentials (validated per provider). Omit to keep; null clears. */
  credentials: z.record(z.string(), z.string().max(500)).nullish(),
  mode: z.enum(["SANDBOX", "LIVE"]).default("SANDBOX"),
  config: z.record(z.string(), z.unknown()).nullish(),
  status: z.enum(["CONNECTED", "DISCONNECTED"]).default("CONNECTED"),
}).strict();

type ConnectionRow = Awaited<ReturnType<PrismaClient["integrationConnection"]["findUniqueOrThrow"]>>;

export function effectiveMode(c: { provider: string; mode: string }): IntegrationMode {
  return MOCK_PROVIDERS.has(c.provider) ? "MOCK" : c.mode === "LIVE" ? "LIVE" : "SANDBOX";
}

const view = (c: ConnectionRow) => ({
  id: c.id, kind: c.kind, provider: c.provider, outletId: c.outletId, externalRef: c.externalRef, status: c.status,
  mode: effectiveMode(c),
  declaredMode: c.mode,
  configured: c.status === "CONNECTED" && (MOCK_PROVIDERS.has(c.provider) || Boolean(c.credentialsEnc) || WEBHOOK_KINDS.has(c.kind as IntegrationKind) || (c.kind === "ACCOUNTING" && c.provider !== "zoho_books")),
  hasWebhookSecret: Boolean(c.webhookSecretEnc),
  hasCredentials: Boolean(c.credentialsEnc),
  config: c.config ? (JSON.parse(c.config) as Record<string, unknown>) : null,
  lastCheckedAt: c.lastCheckedAt, lastSuccessAt: c.lastSuccessAt, lastFailureAt: c.lastFailureAt, lastError: c.lastError, updatedAt: c.updatedAt,
});

function validateFor(d: z.output<typeof upsertSchema>) {
  // Deferred in RESTORA Desktop: gateways and ordering platforms need a public server their webhooks can reach.
  if (d.kind === "PAYMENT" && !isFeatureEnabled("onlinePayments")) throw new ValidationError("Online payment gateways are not available in RESTORA Desktop");
  if ((d.kind === "AGGREGATOR" || d.kind === "POS") && !isFeatureEnabled("aggregators")) throw new ValidationError("Ordering platform connections are not available in RESTORA Desktop");
  if (WEBHOOK_KINDS.has(d.kind) && !d.externalRef) throw new ValidationError("This integration needs the provider's account / store id", { fieldErrors: { externalRef: ["Required"] } });
  if (d.kind !== "PAYMENT" && WEBHOOK_KINDS.has(d.kind) && !d.outletId) throw new ValidationError("POS and aggregator connections must be bound to an outlet", { fieldErrors: { outletId: ["Choose the outlet these orders belong to"] } });
  if ((d.kind === "MESSAGING" || d.kind === "ACCOUNTING" || d.kind === "SHEETS") && d.outletId) throw new ValidationError("Messaging, accounting and spreadsheet connections are organization-wide");
  if (d.kind === "MESSAGING" && !["mock", "twilio", WHATSAPP_CLOUD, "resend", "smtp"].includes(d.provider)) throw new ValidationError(`Unsupported messaging provider "${d.provider}" (mock, twilio for SMS / WhatsApp, whatsapp_cloud for WhatsApp, smtp or resend for e-mail)`);
  if (d.kind === "ACCOUNTING" && ![...ACCOUNTING_FILE_PROVIDERS, ...ACCOUNTING_SYNC_PROVIDERS].includes(d.provider as never)) throw new ValidationError(`Unsupported accounting provider "${d.provider}" (${[...ACCOUNTING_FILE_PROVIDERS, ...ACCOUNTING_SYNC_PROVIDERS].join(", ")})`);
  if (d.kind === "ACCOUNTING" && isSyncProvider(d.provider)) validateSyncConnection(d.provider, d.config, d.credentials);
  if (d.kind === "SHEETS") {
    if (!["google_sheets", "mock"].includes(d.provider)) throw new ValidationError(`Unsupported spreadsheet provider "${d.provider}" (google_sheets, mock)`);
    validateSheetsConnection(d.provider, d.config, d.credentials);
  }
  if (MOCK_PROVIDERS.has(d.provider) && d.mode === "LIVE") throw new ValidationError("A mock provider cannot be LIVE");
  if (d.kind === "PAYMENT" && !CHECKOUT_PROVIDERS.has(d.provider)) throw new ValidationError(`Unsupported payment provider "${d.provider}" (${[...CHECKOUT_PROVIDERS].join(", ")})`);
  if (d.kind === "PAYMENT") {
    // B2: live (real-money) payment connections only on an explicitly approved production deployment.
    const liveKey = typeof d.credentials?.keyId === "string" && d.credentials.keyId.trim().startsWith("rzp_live_");
    const live = livePaymentsStatus();
    if ((d.mode === "LIVE" || liveKey) && !live.allowed) throw new ValidationError(`Live payment connections are not allowed on this deployment: ${live.reason}`, { fieldErrors: { mode: ["Use SANDBOX (test keys) here"] } });
  }
  if (d.kind === "PAYMENT" && d.provider === "razorpay") {
    // Each restaurant uses ITS OWN Razorpay account: its keys and its webhook secret (never the app-wide ones).
    if (d.webhookSecret === null) throw new ValidationError("A Razorpay connection needs its own webhook secret", { fieldErrors: { webhookSecret: ["Required"] } });
    if (d.credentials) {
      const r = razorpayCredentialsSchema.safeParse(d.credentials);
      if (!r.success) throw new ValidationError("Invalid Razorpay keys", { fieldErrors: Object.fromEntries(Object.entries(r.error.flatten().fieldErrors)) });
      assertRazorpayKeyMatchesMode(r.data.keyId, d.mode);
    }
  }
  if (d.credentials && d.kind === "MESSAGING" && d.provider === "twilio") {
    const r = twilioCredentialsSchema.safeParse(d.credentials);
    if (!r.success) throw new ValidationError("Invalid Twilio credentials", { fieldErrors: Object.fromEntries(Object.entries(r.error.flatten().fieldErrors)) });
  }
  if (d.credentials && d.kind === "MESSAGING" && d.provider === WHATSAPP_CLOUD) {
    const r = whatsAppCloudCredentialsSchema.safeParse(d.credentials);
    if (!r.success) throw new ValidationError("Invalid WhatsApp Cloud settings", { fieldErrors: Object.fromEntries(Object.entries(r.error.flatten().fieldErrors)) });
  }
  if (d.credentials && d.kind === "MESSAGING" && d.provider === "resend") {
    const r = resendCredentialsSchema.safeParse(d.credentials);
    if (!r.success) throw new ValidationError("Invalid Resend credentials", { fieldErrors: Object.fromEntries(Object.entries(r.error.flatten().fieldErrors)) });
  }
  if (d.credentials && d.kind === "MESSAGING" && d.provider === "smtp") {
    const r = smtpCredentialsSchema.safeParse(d.credentials);
    if (!r.success) throw new ValidationError("Invalid mail server settings", { fieldErrors: Object.fromEntries(Object.entries(r.error.flatten().fieldErrors)) });
  }
  if (d.kind === "MESSAGING" && d.config) messagingConfigSchema.parse(d.config);
}

export async function listIntegrations(db: PrismaClient, ctx: AccessContext) {
  assertCan(ctx, "integration.manage");
  const rows = await db.integrationConnection.findMany({ where: { organizationId: ctx.organizationId }, orderBy: [{ kind: "asc" }, { provider: "asc" }] });
  return rows.map(view);
}

/** Deployment-level providers (environment configuration, not per tenant). */
export function deploymentProviders() {
  const name = (process.env.PAYMENT_PROVIDER ?? "mock").toLowerCase();
  let payment: { provider: string; mode: IntegrationMode | "UNAVAILABLE"; configured: boolean; note?: string };
  try {
    // The APP-WIDE provider: a non-production fallback only; production uses each restaurant's own connection.
    const p = getCheckoutProvider();
    const implemented = (p as { implemented?: boolean }).implemented !== false;
    const configured = p.name === "mock" ? true : implemented && (p as { configured?: boolean }).configured !== false;
    const note = p.name === "mock" ? "Test gateway — no money moves" : !implemented ? SBI_UPI_UNAVAILABLE : p.name === "upi_emulator" ? (configured ? "Local test bank emulator — no money moves" : "UPI_EMULATOR_BASE / UPI_EMULATOR_API_KEY / UPI_EMULATOR_MERCHANT_ID not set") : undefined;
    payment = { provider: p.name, mode: p.mode, configured, note };
  } catch (e) {
    payment = { provider: name, mode: "UNAVAILABLE", configured: false, note: safeMessage(e) };
  }
  return { payment, mockProvidersAllowed: mockProvidersAllowed() };
}

export async function upsertIntegration(ctx: AccessContext, input: z.input<typeof upsertSchema>, db: PrismaClient = prisma) {
  assertCan(ctx, "integration.manage");
  const d = upsertSchema.parse(input);
  validateFor(d);
  const outletId = d.outletId ?? null;
  if (outletId) {
    const outlet = await db.outlet.findUnique({ where: { id: outletId } });
    if (!outlet || outlet.organizationId !== ctx.organizationId) throw new NotFoundError("Outlet not found");
  }
  try {
    return await save(ctx, d, outletId, db);
  } catch (e) {
    // Lost a concurrent claim on the same provider account.
    if ((e as { code?: string })?.code === "P2002") throw new ConflictError("This provider account is already connected elsewhere");
    throw e;
  }
}

/** LIVE takes real money: only rzp_live_ keys. SANDBOX: only rzp_test_ keys. */
function assertRazorpayKeyMatchesMode(keyId: string, mode: "SANDBOX" | "LIVE") {
  if (keyId.startsWith("rzp_live_") !== (mode === "LIVE")) throw new ValidationError(mode === "LIVE" ? "LIVE needs rzp_live_ keys" : "SANDBOX needs rzp_test_ keys", { fieldErrors: { keyId: ["Key does not match the mode"] } });
}

async function save(ctx: AccessContext, d: z.output<typeof upsertSchema>, outletId: string | null, db: PrismaClient) {
  return db.$transaction(async (tx) => {
    // One provider account belongs to exactly one tenant. The message never reveals which.
    const owner = d.externalRef ? await tx.integrationConnection.findUnique({ where: { kind_provider_externalRef: { kind: d.kind, provider: d.provider, externalRef: d.externalRef } } }) : null;
    if (owner && owner.organizationId !== ctx.organizationId) throw new ConflictError("This provider account is already connected elsewhere");
    const existing = owner ?? (await tx.integrationConnection.findFirst({ where: { organizationId: ctx.organizationId, outletId, kind: d.kind, provider: d.provider } }));
    const secret = d.webhookSecret === undefined ? {} : { webhookSecretEnc: d.webhookSecret === null ? null : encryptSecret(d.webhookSecret) };
    const creds = d.credentials === undefined ? {} : { credentialsEnc: d.credentials === null ? null : encryptSecret(JSON.stringify(d.credentials)) };
    const config = d.config === undefined ? {} : { config: d.config === null ? null : JSON.stringify(d.kind === "MESSAGING" ? messagingConfigSchema.parse(d.config) : d.config) };
    const data = { outletId, externalRef: d.externalRef ?? null, status: d.status, mode: d.mode, ...secret, ...creds, ...config };
    if (d.kind === "PAYMENT" && d.provider === "razorpay" && d.status === "CONNECTED") {
      // A connected Razorpay account must carry its own keys and webhook secret (kept or newly entered).
      const credsEnc = "credentialsEnc" in creds ? creds.credentialsEnc : existing?.credentialsEnc ?? null;
      const secretEnc = "webhookSecretEnc" in secret ? secret.webhookSecretEnc : existing?.webhookSecretEnc ?? null;
      if (!credsEnc) throw new ValidationError("Enter this restaurant's Razorpay key id and key secret", { fieldErrors: { keyId: ["Required"] } });
      if (!secretEnc) throw new ValidationError("Enter this restaurant's Razorpay webhook secret", { fieldErrors: { webhookSecret: ["Required"] } });
      // Kept keys must still match a changed mode.
      if (!("credentialsEnc" in creds)) assertRazorpayKeyMatchesMode(razorpayCredentialsSchema.parse(connectionCredentials({ credentialsEnc: credsEnc })).keyId, d.mode);
    }
    const row = existing
      ? await tx.integrationConnection.update({ where: { id: existing.id }, data })
      : await tx.integrationConnection.create({ data: { organizationId: ctx.organizationId, kind: d.kind, provider: d.provider, ...data } });
    await writeAudit(tx, ctx, {
      action: existing ? "UPDATE" : "CREATE", entityType: "IntegrationConnection", entityId: row.id, outletId: outletId ?? undefined,
      after: {
        kind: d.kind, provider: d.provider, outletId, externalRef: d.externalRef ?? null, status: d.status, mode: d.mode,
        webhookSecret: d.webhookSecret === undefined ? "unchanged" : d.webhookSecret === null ? "cleared" : "set",
        credentials: d.credentials === undefined ? "unchanged" : d.credentials === null ? "cleared" : "set",
        config: d.config === undefined ? "unchanged" : d.config,
      },
    });
    return view(row);
  });
}

async function loadConnection(db: PrismaClient, ctx: AccessContext, id: string) {
  const c = await db.integrationConnection.findUnique({ where: { id } });
  if (!c || c.organizationId !== ctx.organizationId) throw new NotFoundError("Integration not found");
  return c;
}

/** Record a provider call's outcome on the connection (secret-free message). */
export async function recordHealth(db: PrismaClient, connectionId: string, ok: boolean, error?: unknown) {
  const now = new Date();
  await db.integrationConnection.update({ where: { id: connectionId }, data: ok ? { lastCheckedAt: now, lastSuccessAt: now, lastError: null } : { lastCheckedAt: now, lastFailureAt: now, lastError: safeMessage(error ?? "Failed") } });
}

/** Decrypted credentials (server-internal; never returned by an API). */
export function connectionCredentials(c: { credentialsEnc: string | null }): Record<string, string> | null {
  if (!c.credentialsEnc) return null;
  return JSON.parse(decryptSecret(c.credentialsEnc)) as Record<string, string>;
}

export type MessagingHandle = { connection: ConnectionRow; provider: MessagingProvider; config: MessagingConfig };

/** The adapter for one MESSAGING connection, or null when it cannot be built (no credentials, mocks refused in production, unknown provider). */
export function messagingProviderFor(c: ConnectionRow): MessagingHandle | null {
  const config = messagingConfigSchema.parse(c.config ? JSON.parse(c.config) : {});
  if (c.provider === "mock") {
    if (!mockProvidersAllowed()) return null;
    return { connection: c, provider: new MockMessagingProvider(), config };
  }
  if (c.provider === "twilio") {
    const creds = connectionCredentials(c);
    if (!creds) return null;
    return { connection: c, provider: new TwilioMessagingProvider(twilioCredentialsSchema.parse(creds), effectiveMode(c)), config };
  }
  if (c.provider === WHATSAPP_CLOUD) {
    const creds = connectionCredentials(c);
    if (!creds) return null;
    return { connection: c, provider: new WhatsAppCloudProvider(whatsAppCloudCredentialsSchema.parse(creds), effectiveMode(c)), config };
  }
  if (c.provider === "resend") {
    const creds = connectionCredentials(c);
    if (!creds) return null;
    return { connection: c, provider: new ResendEmailProvider(resendCredentialsSchema.parse(creds), effectiveMode(c)), config };
  }
  if (c.provider === "smtp") {
    const creds = connectionCredentials(c);
    if (!creds) return null;
    // Desktop: one restaurant on its own network may use a LAN mail server; a shared deployment may not.
    return { connection: c, provider: new SmtpEmailProvider(smtpCredentialsSchema.parse(creds), effectiveMode(c), { allowInternal: currentEdition() === "desktop" }), config };
  }
  return null;
}

/**
 * The organization's messaging connection + adapter that can carry `channel`, or null when none is connected.
 * Order messages use the default (SMS / WhatsApp, whichever the connection's `channel` says); e-mail needs its own
 * provider connection. The most recently updated connection wins when several qualify.
 */
export async function messagingFor(db: PrismaClient, organizationId: string, channel?: MessageChannel): Promise<MessagingHandle | null> {
  // Nothing leaves the public demo restaurant (services/demo.ts).
  if (await isDemoOrganization(db, organizationId)) return null;
  const rows = await db.integrationConnection.findMany({ where: { organizationId, kind: "MESSAGING", outletId: null, status: "CONNECTED" }, orderBy: { updatedAt: "desc" } });
  for (const c of rows) {
    const h = messagingProviderFor(c);
    if (!h) continue;
    if (channel ? h.provider.supports(channel) : h.provider.supports(h.config.channel)) return h;
  }
  return null;
}

/**
 * Send a real test e-mail through an e-mail connection (Owner, 2026-11-19): the only proof that mail actually
 * leaves. Records the connection's health and an audit row with the masked address; never throws a provider error.
 */
export async function sendTestEmail(ctx: AccessContext, id: string, to: string, db: PrismaClient = prisma): Promise<{ ok: boolean; error: string | null; target: string }> {
  assertCan(ctx, "integration.manage");
  const { normalizeEmail, maskEmail } = await import("@/integrations/messaging");
  const address = normalizeEmail(to);
  if (!address) throw new ValidationError("Enter the e-mail address to send the test to", { fieldErrors: { to: ["Not a valid e-mail address"] } });
  const c = await loadConnection(db, ctx, id);
  if (c.kind !== "MESSAGING") throw new ValidationError("Only e-mail connections can send a test e-mail");
  const m = messagingProviderFor(c);
  if (!m) throw new ValidationError("This connection has no saved credentials yet");
  if (!m.provider.supports("EMAIL")) throw new ValidationError("This provider does not send e-mail");
  let error: string | null = null;
  try {
    await m.provider.send({
      channel: "EMAIL",
      to: address,
      subject: "RESTORA test e-mail",
      body: "This is a test from RESTORA. If you can read it, your restaurant's e-mail works: password resets, address confirmations, campaigns and e-mailed bills will be sent through this connection.",
    });
    await recordHealth(db, c.id, true);
  } catch (e) {
    error = safeMessage(e);
    await recordHealth(db, c.id, false, e);
  }
  await db.$transaction((tx) => writeAudit(tx, ctx, { action: "INTEGRATION_SYNC", entityType: "IntegrationConnection", entityId: c.id, after: { testEmail: error ? "failed" : "sent", to: maskEmail(address), error } }));
  return { ok: !error, error, target: maskEmail(address) };
}

/** Ask the provider whether the connection works. Records the outcome; never throws a provider error to the caller. */
export async function testConnection(ctx: AccessContext, id: string, db: PrismaClient = prisma) {
  assertCan(ctx, "integration.manage");
  const c = await loadConnection(db, ctx, id);
  let ok = false;
  let error: unknown;
  try {
    if (c.kind === "PAYMENT") {
      // The restaurant's OWN credentials (B1), never the app-wide ones.
      const r = await testPaymentConnection(c);
      ok = r.ok;
      if (!r.ok) error = r.error;
    }
    else if (c.kind === "AGGREGATOR") ok = await getAggregatorProvider(c.provider).healthCheck();
    else if (c.kind === "POS") ok = await getPOSProvider(c.provider).healthCheck();
    else if (c.kind === "MESSAGING") {
      const m = messagingProviderFor(c);
      ok = m ? await m.provider.healthCheck() : false;
      if (!m) error = "Messaging is not connected or has no credentials";
    } else if (c.kind === "ACCOUNTING" && isSyncProvider(c.provider)) {
      // Sync providers are really reached (Tally gateway / Zoho organisation); file formats have nothing to reach.
      const { syncClientFor } = await import("@/server/services/accountingSync");
      const { mappingFor } = await import("@/server/services/accounting");
      ok = await syncClientFor(c, await mappingFor(db, ctx.organizationId)).healthCheck();
    } else if (c.kind === "SHEETS") {
      const { sheetsProviderFor } = await import("@/server/services/sheetsSync");
      ok = await sheetsProviderFor(c).healthCheck();
    } else ok = true; // ACCOUNTING file formats: nothing to reach
    if (!ok && !error) error = "Provider did not confirm the connection";
  } catch (e) {
    error = e;
  }
  await recordHealth(db, c.id, ok, error);
  await db.$transaction((tx) => writeAudit(tx, ctx, { action: "INTEGRATION_SYNC", entityType: "IntegrationConnection", entityId: c.id, after: { test: ok ? "ok" : "failed", error: ok ? null : safeMessage(error) } }));
  return view(await db.integrationConnection.findUniqueOrThrow({ where: { id: c.id } }));
}

/** Integration audit history (connections, printers, jobs, deliveries) — secrets never appear in audit rows. */
export async function integrationAudit(db: PrismaClient, ctx: AccessContext, take = 100) {
  assertCan(ctx, "integration.manage");
  const rows = await db.auditLog.findMany({
    where: { organizationId: ctx.organizationId, entityType: { in: ["IntegrationConnection", "Printer", "PrintJob", "IntegrationDelivery", "AccountingExport", "AccountingMapping", "SheetsSync", "SheetSyncConflict", "AggregatorStatement", "AggregatorCharge"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: Math.min(take, 200),
    select: { id: true, action: true, entityType: true, entityId: true, actorId: true, outletId: true, createdAt: true, after: true },
  });
  return rows;
}
