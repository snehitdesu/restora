/**
 * Printing & cash drawer (Phase 7). Business events never wait on, or depend
 * on, a printer: a print is a PrintJob with its own status; a printer that is
 * off produces a FAILED job (retryable, bounded), never a failed order,
 * payment or drawer movement.
 *
 *  - First prints are de-duplicated: one `receipt:<order>:<printer>` and one
 *    `kot:<kot>:<printer>` job ever (a double tap / repeated auto-print
 *    returns the existing job). Reprints are separate jobs that need a reason
 *    and are audited.
 *  - KOT routing: a KOT (or BOTH) printer with `station` set prints that
 *    station's tickets; without it, every station's. A BOTH printer is one
 *    physical printer for receipts and kitchen tickets.
 *  - SIMULATED printers (no hardware) mark jobs SIMULATED — never PRINTED.
 *  - WINDOWS printers (RESTORA Desktop: a USB printer on its Windows driver):
 *    this server cannot reach them. The job is stored QUEUED with its page
 *    (html.ts); the desktop app claims it (PRINTING), prints it silently to the
 *    named Windows printer and reports back. Windows accepting the job is
 *    SPOOLED — never PRINTED: nothing tells RESTORA that paper came out.
 *    Automatic retries only follow a failure the desktop app reports (nothing
 *    was handed to Windows), are bounded, and stop after a few minutes so a
 *    ticket is never printed long after the order. A job whose outcome is
 *    unknown (the app stopped mid-print) is never retried automatically.
 */
import { randomUUID } from "node:crypto";
import { daySalesSummary } from "@/server/services/daySummary";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { patchOf } from "@/server/zodPatch";
import { prisma } from "@/server/db/client";
import { type AccessContext, assertOutletAccess, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { assertCan, can } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { getOrderBill, getPaymentAck, orderRef } from "@/server/services/bill";
import { bytes, daySummaryDoc, kotDoc, kotVoidDoc, paymentAckDoc, plain, receiptDoc, stamp, testDoc, type Doc, type KotData } from "@/integrations/printer/escpos";
import { groupKotLines } from "@/domain/kotPrint";
import { docToHtml, KITCHEN_INSET_MM, THERMAL_INSET_MM } from "@/integrations/printer/html";
import { a4ReceiptHtml } from "@/integrations/printer/a4";
import { kotColumns, paperForChars, printerProfile, receiptColumns, widthProblem } from "@/integrations/printer/profile";
import { activeTemplate, formatForPaper, templateVersionConfig } from "@/server/services/receiptTemplates";
import type { ReceiptTemplateConfig } from "@/domain/receiptTemplate";
import { printerAddressProblem, probePrinter, sendToPrinter } from "@/integrations/printer";
import { systemContext } from "@/server/auth/context";
import { createNotificationTx } from "@/server/services/notifications";
import { log } from "@/server/observability/log";
import { inc } from "@/server/observability/metrics";
import { allergenLabels, parseAllergens } from "@/domain/allergens";

export const MAX_PRINT_ATTEMPTS = 5;

/** Printers that print receipts / kitchen tickets (BOTH = one printer for both). */
const RECEIPT_ROLES = ["RECEIPT", "BOTH"];
const KOT_ROLES = ["KOT", "BOTH"];

/** Windows printers: delay before automatic retry n (after the desktop app reported that nothing reached Windows). */
export const WINDOWS_RETRY_DELAYS_MS = [15_000, 30_000, 60_000, 120_000] as const;
/**
 * A Windows job the desktop app has not taken within this long is not printed automatically any more (RESTORA was
 * closed, or the printer was switched off in RESTORA): yesterday's kitchen ticket must not come out at today's start.
 * It stays in the print queue as FAILED, to print again by hand if still needed.
 */
export const WINDOWS_AUTO_PRINT_WINDOW_MS = 5 * 60_000;

/**
 * Network printers: delay before automatic retry n of a kitchen ticket or a bill. Only while the job is younger than
 * NETWORK_AUTO_RETRY_WINDOW_MS, so a ticket never comes out long after the order. Drawer kicks, tests and reports are
 * never retried by themselves.
 */
export const NETWORK_RETRY_DELAYS_MS = [15_000, 30_000, 60_000] as const;
export const NETWORK_AUTO_RETRY_WINDOW_MS = 5 * 60_000;
const AUTO_RETRY_KINDS = ["RECEIPT", "KOT"];

/** When a failed network print is tried again by itself, or null (given up: the people who manage the outlet are told). */
export function networkRetryAt(job: { kind: string; createdAt?: Date | null }, attemptsSoFar: number, now: Date): Date | null {
  if (!AUTO_RETRY_KINDS.includes(job.kind) || attemptsSoFar > NETWORK_RETRY_DELAYS_MS.length || attemptsSoFar >= MAX_PRINT_ATTEMPTS) return null;
  const at = new Date(now.getTime() + NETWORK_RETRY_DELAYS_MS[attemptsSoFar - 1]);
  if (!job.createdAt || at.getTime() - job.createdAt.getTime() > NETWORK_AUTO_RETRY_WINDOW_MS) return null;
  return at;
}

const PRINT_FAILED_WORDS: Record<string, string> = { KOT: "A kitchen ticket could not be printed.", RECEIPT: "A bill could not be printed.", REPORT: "A report could not be printed.", DRAWER: "The cash drawer did not open." };

/** Tell the people who manage the outlet that a print gave up. One unread note per printer per half hour. Never throws. */
async function notifyPrintGaveUp(db: PrismaClient, job: { organizationId: string; outletId: string; kind: string }, printerName: string) {
  if (job.kind === "TEST") return;
  try {
    const ctx = systemContext(job.organizationId, [job.outletId]);
    await db.$transaction((tx) => createNotificationTx(tx, ctx, {
      outletId: job.outletId, type: "PRINT_FAILED", title: `Printing failed on ${printerName}`,
      body: `${PRINT_FAILED_WORDS[job.kind] ?? "A print failed."} Check the printer's power, paper and cable, then try again from the print queue.`,
      dedupeWindowMinutes: 30,
    }));
  } catch (e) {
    log.error("print failure notification failed", { event: "print_notify_failed", error: e });
  }
}
export const WINDOWS_NOT_TAKEN = "Not printed: the counter PC did not pick it up within 5 minutes. Check RESTORA is open on that PC, then print again if it is still needed";
export const WINDOWS_OUTCOME_UNKNOWN = "RESTORA stopped while sending this to Windows: it may or may not have printed. Check the paper before printing again";

/** A Windows printer name as Windows lists it (no control characters). */
const windowsName = z.string().trim().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/, "Invalid Windows printer name");

const printerSchema = z
  .object({
    outletId: z.string().min(1),
    name: z.string().trim().min(1).max(60),
    role: z.enum(["RECEIPT", "KOT", "BOTH"]),
    station: z.string().trim().min(1).max(40).nullish(),
    transport: z.enum(["NETWORK_ESCPOS", "WINDOWS", "SIMULATED"]),
    host: z.string().trim().max(45).nullish(),
    port: z.number().int().min(1).max(65535).default(9100),
    windowsPrinterName: windowsName.nullish(),
    width: z.number().int().min(24).max(64).default(42),
    paperWidthMm: z.union([z.literal(58), z.literal(80)]).optional(),
    cashDrawer: z.boolean().default(false),
    autoPrint: z.boolean().default(true),
    // Owner, 2026-11-19: the bill prints by itself when it is paid, like the KOT when it is sent.
    autoReceipt: z.boolean().default(true),
    // Owner, 2026-11-22: the bill also prints with the kitchen ticket when the order is sent ("KOT & Print").
    autoBill: z.boolean().default(true),
    /** KOT / BOTH: "Large print" item lines on kitchen tickets. Off by default: the Owner's KOT format is normal size. */
    kotDoubleSize: z.boolean().default(false),
    active: z.boolean().default(true),
  })
  .strict();
const patchSchema = patchOf(printerSchema.omit({ outletId: true })).strict();

type PrinterRow = Awaited<ReturnType<PrismaClient["printer"]["findUniqueOrThrow"]>>;

const view = (p: PrinterRow) => ({
  id: p.id, outletId: p.outletId, name: p.name, role: p.role, station: p.station, transport: p.transport, host: p.host, port: p.port,
  windowsPrinterName: p.windowsPrinterName, width: p.width, paperWidthMm: p.paperWidthMm, kotDoubleSize: p.kotDoubleSize,
  cashDrawer: p.cashDrawer, autoPrint: p.autoPrint, autoReceipt: p.autoReceipt, autoBill: p.autoBill, active: p.active, lastStatus: p.lastStatus, lastError: p.lastError, lastSeenAt: p.lastSeenAt,
  /** MOCK for SIMULATED printers: nothing reaches paper. */
  mode: p.transport === "SIMULATED" ? "MOCK" : "LIVE",
});

/**
 * Who prints this server's Windows-printer jobs: RESTORA Desktop on this computer ("this-computer"), the counter PCs of a
 * cloud-hosted restaurant through print stations ("print-station", PRINT_STATIONS_ENABLED=1), or nobody ("none").
 */
/** GET /api/print/capabilities: for staff who may see this outlet's printers (the printer form offers Windows printers accordingly). */
export async function printCapabilities(db: PrismaClient, ctx: AccessContext, outletId: string) {
  await assertOutletInOrg(db, ctx, outletId); // another tenant's outlet is 404
  if (!can(ctx, "outlet.manage", outletId) && !can(ctx, "order.view", outletId) && !can(ctx, "kot.view", outletId)) throw new ForbiddenError("Missing permission to view printers");
  return { windowsPrinters: windowsPrinting() };
}

export function windowsPrinting(env: NodeJS.ProcessEnv = process.env): "this-computer" | "print-station" | "none" {
  if (env.AHAROS_DESKTOP === "1") return "this-computer";
  return env.PRINT_STATIONS_ENABLED === "1" ? "print-station" : "none";
}

function validateTransport(d: { transport?: string; host?: string | null; port?: number; windowsPrinterName?: string | null; cashDrawer?: boolean }) {
  if (d.transport === "NETWORK_ESCPOS") {
    const problem = printerAddressProblem(d.host, d.port);
    if (problem) throw new ValidationError(problem, { fieldErrors: { host: [problem] } });
  }
  if (d.transport === "WINDOWS") {
    // RESTORA Desktop prints to its own Windows printers; a cloud-hosted restaurant through a print station (Option A).
    if (windowsPrinting() === "none") throw new ValidationError("A printer installed in Windows can only be used by RESTORA Desktop on that computer, or by a print station of a cloud-hosted restaurant", { fieldErrors: { transport: ["RESTORA Desktop or print stations only"] } });
    if (!d.windowsPrinterName) throw new ValidationError("Choose the printer as Windows lists it", { fieldErrors: { windowsPrinterName: ["Required"] } });
    // The drawer kick is raw ESC/POS on the printer's port; a Windows driver does not pass it through (docs/handover/epson-usb-printer-setup.md).
    if (d.cashDrawer) throw new ValidationError("RESTORA cannot open a cash drawer through a Windows printer. Use the printer driver's own drawer setting, or a network printer", { fieldErrors: { cashDrawer: ["Not available for Windows printers"] } });
  }
}

/** The roll must carry the characters per line (integrations/printer/profile.ts CHARS_RANGE; V6 3c). */
function validateProfile(paperWidthMm: number, width: number) {
  const problem = widthProblem(paperWidthMm, width);
  if (problem) throw new ValidationError(problem, { fieldErrors: { width: [problem] } });
}

async function loadPrinter(db: PrismaClient, ctx: AccessContext, printerId: string) {
  const p = await db.printer.findUnique({ where: { id: printerId } });
  if (!p || p.organizationId !== ctx.organizationId) throw new NotFoundError("Printer not found");
  assertOutletAccess(ctx, p.outletId);
  return p;
}

// ---------------- configuration ----------------

export async function listPrinters(db: PrismaClient, ctx: AccessContext, outletId: string) {
  await assertOutletInOrg(db, ctx, outletId); // another tenant's outlet is 404
  if (!can(ctx, "outlet.manage", outletId) && !can(ctx, "order.view", outletId) && !can(ctx, "kot.view", outletId)) throw new ForbiddenError("Missing permission to view printers");
  const rows = await db.printer.findMany({ where: { organizationId: ctx.organizationId, outletId }, orderBy: [{ role: "asc" }, { name: "asc" }] });
  return rows.map(view);
}

export async function createPrinter(ctx: AccessContext, input: z.input<typeof printerSchema>, db: PrismaClient = prisma) {
  const d = printerSchema.parse(input);
  await assertOutletInOrg(db, ctx, d.outletId);
  assertCan(ctx, "outlet.manage", d.outletId);
  validateTransport(d);
  // A missing paper width is implied by the characters per line (32 or fewer = a 58 mm roll).
  const paperWidthMm = d.paperWidthMm ?? paperForChars(d.width);
  validateProfile(paperWidthMm, d.width);
  return db.$transaction(async (tx) => {
    if (await tx.printer.findUnique({ where: { organizationId: ctx.organizationId, outletId_name: { outletId: d.outletId, name: d.name } } })) throw new ValidationError(`A printer named "${d.name}" already exists at this outlet`);
    const p = await tx.printer.create({
      data: {
        organizationId: ctx.organizationId, ...d, station: d.station ?? null, host: d.transport === "NETWORK_ESCPOS" ? d.host : null,
        windowsPrinterName: d.transport === "WINDOWS" ? d.windowsPrinterName : null, paperWidthMm,
      },
    });
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "Printer", entityId: p.id, outletId: p.outletId, after: view(p) });
    return view(p);
  });
}

export async function updatePrinter(ctx: AccessContext, printerId: string, input: z.input<typeof patchSchema>, db: PrismaClient = prisma) {
  const d = patchSchema.parse(input);
  const before = await loadPrinter(db, ctx, printerId);
  assertCan(ctx, "outlet.manage", before.outletId);
  const merged = {
    transport: d.transport ?? before.transport, host: d.host !== undefined ? d.host : before.host, port: d.port ?? before.port,
    windowsPrinterName: d.windowsPrinterName !== undefined ? d.windowsPrinterName : before.windowsPrinterName, cashDrawer: d.cashDrawer ?? before.cashDrawer,
  };
  validateTransport(merged);
  // Only a change of roll or characters is checked: a printer saved before V6 3c keeps working until it is edited.
  if (d.width !== undefined || d.paperWidthMm !== undefined) validateProfile(d.paperWidthMm ?? before.paperWidthMm, d.width ?? before.width);
  return db.$transaction(async (tx) => {
    const p = await tx.printer.update({
      where: { organizationId: ctx.organizationId, id: printerId },
      data: { ...d, host: merged.transport === "NETWORK_ESCPOS" ? merged.host : null, windowsPrinterName: merged.transport === "WINDOWS" ? merged.windowsPrinterName : null },
    });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Printer", entityId: p.id, outletId: p.outletId, before: view(before), after: view(p) });
    return view(p);
  });
}

/** Probe the printer (TCP connect; nothing printed) and record its status. */
export async function printerStatus(ctx: AccessContext, printerId: string, db: PrismaClient = prisma) {
  const p = await loadPrinter(db, ctx, printerId);
  if (!can(ctx, "outlet.manage", p.outletId) && !can(ctx, "order.view", p.outletId)) throw new ForbiddenError("Missing permission to check printers");
  // Windows owns a Windows printer's status (Settings → Printers); its last job's outcome is on the printer row.
  if (p.transport === "WINDOWS") return { ...view(p), simulated: false };
  const r = await probePrinter(p);
  const updated = await db.printer.update({ where: { organizationId: ctx.organizationId, id: p.id }, data: { lastStatus: r.online ? "ONLINE" : "OFFLINE", lastError: r.error ?? null, ...(r.online ? { lastSeenAt: new Date() } : {}) } });
  return { ...view(updated), simulated: r.simulated };
}

// ---------------- jobs ----------------

type JobInput = { printer: PrinterRow; kind: "RECEIPT" | "KOT" | "TEST" | "DRAWER" | "REPORT"; dedupeKey: string; doc: Doc; sourceType?: string; sourceId?: string; reprintOfId?: string; reason?: string; cut?: boolean; kick?: boolean };

/**
 * Create the job (unique dedupeKey — a repeat returns the existing job) and
 * send it. The send happens outside any business transaction.
 */
async function runJob(db: PrismaClient, ctx: AccessContext, j: JobInput) {
  const content = plain(j.doc);
  let job = await db.printJob.findUnique({ where: { organizationId_dedupeKey: { organizationId: ctx.organizationId, dedupeKey: j.dedupeKey } } });
  if (job) return { job, duplicate: true };
  const windows = j.printer.transport === "WINDOWS";
  try {
    job = await db.printJob.create({
      data: {
        organizationId: ctx.organizationId, outletId: j.printer.outletId, printerId: j.printer.id, kind: j.kind, sourceType: j.sourceType, sourceId: j.sourceId, dedupeKey: j.dedupeKey, content, reprintOfId: j.reprintOfId, reason: j.reason, requestedById: ctx.userId === "system" ? null : ctx.userId,
        // Waiting for RESTORA Desktop to take it (claimWindowsJobs); nextAttemptAt = queued since.
        ...(windows ? { html: windowsPage(j.printer, j.doc, j.kind), nextAttemptAt: new Date() } : {}),
      },
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") {
      const winner = await db.printJob.findUnique({ where: { organizationId_dedupeKey: { organizationId: ctx.organizationId, dedupeKey: j.dedupeKey } } });
      if (winner) return { job: winner, duplicate: true };
    }
    throw e;
  }
  if (windows) {
    log.info("print job queued for RESTORA Desktop", { event: "print_queued", jobId: job.id, kind: job.kind, printerId: j.printer.id });
    return { job, duplicate: false };
  }
  return { job: await send(db, ctx, job, j.printer, bytes(j.doc, { cut: j.cut, kickDrawer: j.kick, doubleStrike: j.kind === "KOT" })), duplicate: false };
}

/** The page a Windows printer receives: the same lines as the ESC/POS ticket, sized for the printer's roll. */
function windowsPage(printer: Pick<PrinterRow, "paperWidthMm" | "width" | "kotDoubleSize" | "transport">, doc: Doc, kind: string) {
  const profile = printerProfile(printer);
  // Kitchen tickets (and their VOID slips, also kind KOT) print dark, at kitchen columns, in a centred block with a
  // safety gap on both sides (html.ts KITCHEN_INSET_MM).
  if (kind === "KOT") return docToHtml(doc, { paperWidthMm: profile.paperWidthMm, chars: kotColumns(printer), title: "RESTORA kot", dark: true, insetMm: KITCHEN_INSET_MM });
  // Bills and receipts (Owner, 2026-11-19): the same placement as the kitchen ticket (same columns, same centred
  // block), solid black at normal weight. Test pages and payment slips are laid out at the same width.
  if (kind === "RECEIPT" || kind === "TEST" || kind === "REPORT") return docToHtml(doc, { paperWidthMm: profile.paperWidthMm, chars: receiptColumns(printer), title: `RESTORA ${kind.toLowerCase()}`, solid: true, insetMm: THERMAL_INSET_MM });
  return docToHtml(doc, { paperWidthMm: profile.paperWidthMm, chars: profile.chars, title: `RESTORA ${kind.toLowerCase()}` });
}

async function send(db: PrismaClient, ctx: AccessContext, job: { id: string; organizationId: string; attempts: number; kind: string; outletId: string; sourceType: string | null; sourceId: string | null; reprintOfId: string | null; createdAt?: Date | null }, printer: PrinterRow, data: Buffer) {
  const r = await sendToPrinter(printer, data);
  const now = new Date();
  const status = r.ok ? (r.simulated ? "SIMULATED" : "PRINTED") : "FAILED";
  if (!r.ok) {
    inc("restora_integration_failures_total", { kind: job.kind === "DRAWER" ? "drawer" : "print" });
    log.warn("print job failed", { event: "print_failed", jobId: job.id, kind: job.kind, printerId: printer.id, attempt: job.attempts + 1, error: r.error });
  }
  const retryAt = r.ok || !r.retryable ? null : networkRetryAt(job, job.attempts + 1, now);
  const updated = await db.printJob.update({ where: { organizationId: ctx.organizationId, id: job.id }, data: { status, attempts: job.attempts + 1, lastError: r.ok ? null : r.error, printedAt: r.ok ? now : null, nextAttemptAt: retryAt } });
  await db.printer.update({ where: { organizationId: ctx.organizationId, id: printer.id }, data: r.ok ? { lastStatus: "ONLINE", lastError: null, lastSeenAt: now } : { lastStatus: "OFFLINE", lastError: r.error } });
  if (!r.ok && !retryAt) await notifyPrintGaveUp(db, job, printer.name);
  await db.$transaction((tx) => writeAudit(tx, ctx, { action: job.kind === "DRAWER" ? "DRAWER_OPEN" : "PRINT", entityType: "PrintJob", entityId: job.id, outletId: job.outletId, after: { kind: job.kind, printer: printer.name, status, attempt: job.attempts + 1, source: job.sourceType ? `${job.sourceType}:${job.sourceId}` : null, reprintOf: job.reprintOfId, error: r.ok ? null : r.error } }));
  return updated;
}

const jobView = (j: { id: string; kind: string; status: string; attempts: number; lastError: string | null; printerId: string; sourceType: string | null; sourceId: string | null; reprintOfId: string | null; reason: string | null; createdAt: Date; printedAt: Date | null; claimedAt?: Date | null; nextAttemptAt?: Date | null }) => ({
  id: j.id, kind: j.kind, status: j.status, attempts: j.attempts, lastError: j.lastError, printerId: j.printerId, sourceType: j.sourceType, sourceId: j.sourceId, reprintOfId: j.reprintOfId, reason: j.reason, createdAt: j.createdAt, printedAt: j.printedAt,
  /** Windows jobs: when RESTORA Desktop took it / when it retries on its own (FAILED). */
  claimedAt: j.claimedAt ?? null, nextAttemptAt: j.status === "FAILED" ? j.nextAttemptAt ?? null : null,
});

/** The bill's date and time (Owner format): when it was paid, else when the order was opened; outlet time. */
const billStamp = (bill: { paidAt: string | null; createdAt: string; restaurant: { timezone: string } }) => stamp(bill.paidAt ?? bill.createdAt, bill.restaurant.timezone);

const timeLabel = (d: Date | string, tz: string) => new Intl.DateTimeFormat("en-IN", { timeZone: tz, dateStyle: "short", timeStyle: "short" }).format(new Date(d));

const reprintSchema = z.object({ printerId: z.string().min(1).optional(), reprint: z.boolean().default(false), reason: z.string().trim().min(3).max(200).optional() }).strict()
  .refine((d) => !d.reprint || Boolean(d.reason), { message: "A reprint needs a reason", path: ["reason"] });

/**
 * The template a receipt prints with (V6 increment 8), for the printer's roll: an order with a tax invoice uses the
 * versions recorded when the invoice was issued (so it reprints as issued; none recorded = the default layout); an
 * order without one uses the outlet's active template.
 */
async function receiptTemplateFor(db: PrismaClient, ctx: AccessContext, orderId: string, printer: Pick<PrinterRow, "outletId" | "paperWidthMm">): Promise<ReceiptTemplateConfig> {
  const format = formatForPaper(printer.paperWidthMm);
  const invoice = await db.taxInvoice.findFirst({ where: { organizationId: ctx.organizationId, orderId, kind: "INVOICE" }, select: { templateSnapshot: true } });
  if (invoice) {
    let snapshot: Record<string, string | null> = {};
    try {
      snapshot = invoice.templateSnapshot ? (JSON.parse(invoice.templateSnapshot) as Record<string, string | null>) : {};
    } catch {
      snapshot = {};
    }
    return templateVersionConfig(db, ctx.organizationId, snapshot[format] ?? null);
  }
  return (await activeTemplate(db, ctx.organizationId, printer.outletId, format)).config;
}

/** The order's bill / receipt on an A4 page (HTML for the browser's print dialog), with the A4 template (V6 increment 8). */
/**
 * The bill exactly as the outlet's bill printer prints it (same lines, same columns, same template), for the POS bill
 * page's browser print. Without a bill printer: an 80 mm roll at the standard 42 columns. The caller has already
 * authorised the order (getOrderBill).
 */
export async function thermalBillDoc(db: PrismaClient, ctx: AccessContext, bill: Awaited<ReturnType<typeof getOrderBill>>, outletId: string): Promise<{ lines: Doc; chars: number; paperWidthMm: 58 | 80 }> {
  const printer = await db.printer.findFirst({ where: { organizationId: ctx.organizationId, outletId, role: { in: RECEIPT_ROLES }, active: true }, orderBy: { createdAt: "asc" } });
  const layout = printer ?? { outletId, paperWidthMm: 80, width: 42, transport: "WINDOWS" };
  const paperWidthMm = printerProfile({ paperWidthMm: layout.paperWidthMm, width: layout.width }).paperWidthMm;
  const chars = receiptColumns(layout);
  const lines = receiptDoc(bill, chars, { at: billStamp(bill), template: await receiptTemplateFor(db, ctx, bill.orderId, { outletId, paperWidthMm: layout.paperWidthMm }) });
  return { lines: lines.filter((l) => !l.raw), chars, paperWidthMm };
}

export async function printA4Receipt(ctx: AccessContext, orderId: string, db: PrismaClient = prisma) {
  const bill = await getOrderBill(db, ctx, orderId); // org / outlet / order.view checks
  const order = await db.order.findFirstOrThrow({ where: { id: orderId, organizationId: ctx.organizationId }, select: { outletId: true } });
  const invoice = await db.taxInvoice.findFirst({ where: { organizationId: ctx.organizationId, orderId, kind: "INVOICE" }, select: { templateSnapshot: true } });
  let template: ReceiptTemplateConfig;
  if (invoice) {
    let snap: Record<string, string | null> = {};
    try { snap = invoice.templateSnapshot ? JSON.parse(invoice.templateSnapshot) : {}; } catch { snap = {}; }
    template = await templateVersionConfig(db, ctx.organizationId, snap.A4 ?? null);
  } else template = (await activeTemplate(db, ctx.organizationId, order.outletId, "A4")).config;
  return { html: a4ReceiptHtml(bill, { at: billStamp(bill), template }) };
}

/** Print the order's bill / receipt on the outlet's receipt printer (or a chosen one). */
export async function printReceipt(ctx: AccessContext, orderId: string, input: z.input<typeof reprintSchema> = {}, db: PrismaClient = prisma) {
  const d = reprintSchema.parse(input);
  const bill = await getOrderBill(db, ctx, orderId); // org / outlet / order.view checks
  const order = await db.order.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: orderId }, select: { outletId: true } });
  const printer = d.printerId
    ? await loadPrinter(db, ctx, d.printerId)
    : await db.printer.findFirst({ where: { organizationId: ctx.organizationId, outletId: order.outletId, role: { in: RECEIPT_ROLES }, active: true }, orderBy: { createdAt: "asc" } });
  if (!printer || printer.outletId !== order.outletId) throw new ValidationError("No receipt printer is set up at this outlet");
  // The paid receipt is printed first once per printer. A bill printed while something is still due is another
  // document: first print once per amount paid and total (after a part payment the new balance prints without a
  // reason), and it never uses up the paid receipt's own first print.
  const first = bill.kind === "RECEIPT" ? `receipt:${orderId}:${printer.id}` : `bill:${orderId}:${printer.id}:${bill.paid}:${bill.total}`;
  const original = await db.printJob.findUnique({ where: { organizationId_dedupeKey: { organizationId: ctx.organizationId, dedupeKey: first } } });
  const reprint = d.reprint && Boolean(original);
  const doc = receiptDoc(bill, receiptColumns(printer), { reprint, at: billStamp(bill), template: await receiptTemplateFor(db, ctx, orderId, printer) });
  const r = await runJob(db, ctx, { printer, kind: "RECEIPT", dedupeKey: reprint ? `reprint:${randomUUID()}` : first, doc, sourceType: "Order", sourceId: orderId, reprintOfId: reprint ? original!.id : undefined, reason: reprint ? d.reason : undefined });
  return { ...jobView(r.job), duplicate: r.duplicate };
}

/**
 * Print the acknowledgment of one payment (a share or a part payment: bill.ts PaymentAck) on the outlet's receipt
 * printer. First print once per payment per printer; a reprint needs a reason and is audited, as for a receipt.
 */
export async function printPaymentAck(ctx: AccessContext, paymentId: string, input: z.input<typeof reprintSchema> = {}, db: PrismaClient = prisma) {
  const d = reprintSchema.parse(input);
  const ack = await getPaymentAck(db, ctx, paymentId); // org / outlet / order.view checks; confirmed payments only
  const order = await db.order.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: ack.orderId }, select: { outletId: true } });
  const printer = d.printerId
    ? await loadPrinter(db, ctx, d.printerId)
    : await db.printer.findFirst({ where: { organizationId: ctx.organizationId, outletId: order.outletId, role: { in: RECEIPT_ROLES }, active: true }, orderBy: { createdAt: "asc" } });
  if (!printer || printer.outletId !== order.outletId) throw new ValidationError("No receipt printer is set up at this outlet");
  const first = `payack:${paymentId}:${printer.id}`;
  const original = await db.printJob.findUnique({ where: { organizationId_dedupeKey: { organizationId: ctx.organizationId, dedupeKey: first } } });
  const reprint = d.reprint && Boolean(original);
  const doc = paymentAckDoc(ack, receiptColumns(printer), { reprint, timeLabel: timeLabel(ack.payment.at, ack.restaurant.timezone) });
  const r = await runJob(db, ctx, { printer, kind: "RECEIPT", dedupeKey: reprint ? `reprint:${randomUUID()}` : first, doc, sourceType: "Payment", sourceId: paymentId, reprintOfId: reprint ? original!.id : undefined, reason: reprint ? d.reason : undefined });
  return { ...jobView(r.job), duplicate: r.duplicate };
}

/**
 * What a kitchen ticket prints (V6 3b). Lines are grouped for the paper only (domain/kotPrint.ts groupKotLines): the
 * KOT and order rows are not touched. The round comes from Kot.round; a ticket made before that column existed takes
 * its position among the order's tickets at the same station. `voided`: the VOID slip shows the ticket's lines as they
 * were sent, cancelled ones included; otherwise only live lines print.
 */
async function kotData(db: PrismaClient, ctx: AccessContext, kotId: string, opts: { voided?: boolean; onlyKotItemIds?: string[] } = {}) {
  const kot = await db.kot.findUnique({
    where: { id: kotId },
    include: {
      items: { include: { orderItem: { select: { menuItemId: true, variantId: true, notes: true, station: true, createdAt: true, modifiers: { select: { name: true } }, menuItem: { select: { allergens: true } } } } } },
      station: { select: { name: true } },
      order: { select: { id: true, channel: true, token: true, notes: true, createdById: true, table: { select: { code: true } } } },
    },
  });
  if (!kot || kot.organizationId !== ctx.organizationId) throw new NotFoundError("KOT not found");
  assertOutletAccess(ctx, kot.outletId);
  if (!can(ctx, "kot.view", kot.outletId) && !can(ctx, "order.view", kot.outletId)) throw new ForbiddenError("Missing permission to print kitchen tickets");
  // A cancelled ticket is never sent to the kitchen again (its VOID slip is the only paper it gets).
  if (kot.status === "CANCELLED" && !opts.voided) throw new ValidationError(`KOT ${kot.number} was cancelled; it is not printed again`);
  const kotOutlet = await db.outlet.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: kot.outletId }, select: { timezone: true, isTraining: true } });
  const tz = kotOutlet.timezone;
  // "Earlier tickets at this station": the station record when there is one, else the station its lines were sent to
  // (createKOTsForOrder splits a send by the lines' station; an outlet need not have KitchenStation records).
  const stationOf = (k: { stationId: string | null; items: Array<{ orderItem: { station: string } | null }> }) => k.stationId ?? `line:${k.items.find((i) => i.orderItem)?.orderItem?.station ?? "KITCHEN"}`;
  const siblings = await db.kot.findMany({ where: { organizationId: ctx.organizationId, orderId: kot.orderId, id: { not: kot.id } }, select: { number: true, createdAt: true, stationId: true, items: { select: { orderItem: { select: { station: true } } } } } });
  const here = stationOf(kot);
  const before = siblings.filter((k) => stationOf(k) === here && (k.createdAt < kot.createdAt || (k.createdAt.getTime() === kot.createdAt.getTime() && k.number < kot.number)));
  // Lines in the order they were added to the order.
  const lines = kot.items
    .filter((i) => (opts.onlyKotItemIds ? opts.onlyKotItemIds.includes(i.id) : opts.voided || i.status !== "CANCELLED"))
    .sort((a, b) => (a.orderItem?.createdAt?.getTime() ?? 0) - (b.orderItem?.createdAt?.getTime() ?? 0));
  // "Waiter": whoever entered the order (Owner format); none for guest QR / platform orders.
  const waiter = kot.order.createdById ? (await db.user.findFirst({ where: { id: kot.order.createdById, organizationId: ctx.organizationId }, select: { name: true } }))?.name ?? null : null;
  const data: KotData = {
    ...(kotOutlet.isTraining ? { training: true } : {}),
    // KOT-D6 (V6 3c): the station the send used, also without KitchenStation records, so a BAR ticket says BAR and
    // reaches the BAR printer (kotPrinters) instead of printing as KITCHEN on the station-less printers only.
    number: kot.number, token: kot.order.token, station: kot.station?.name ?? lineStation(kot), table: kot.order.table?.code ?? null, channel: kot.order.channel, orderRef: orderRef(kot.order.id), createdAt: stamp(kot.createdAt, tz).time, date: stamp(kot.createdAt, tz).date, waiter, orderNote: kot.order.notes ?? null,
    round: kot.round ?? before.length + 1,
    earlierKots: before.map((k) => k.number).sort((a, b) => a - b),
    items: groupKotLines(lines.map((i) => ({ name: i.name, qty: i.qty, menuItemId: i.orderItem?.menuItemId ?? null, variantId: i.orderItem?.variantId ?? null, modifiers: i.orderItem?.modifiers.map((m) => m.name) ?? [], allergens: allergenLabels(parseAllergens(i.orderItem?.menuItem?.allergens)), notes: i.orderItem?.notes ?? null }))),
  };
  return { kot, data, timezone: tz };
}

const kotPrinters = (db: PrismaClient, ctx: AccessContext, outletId: string, station: string | null, autoOnly: boolean) =>
  db.printer.findMany({ where: { organizationId: ctx.organizationId, outletId, role: { in: KOT_ROLES }, active: true, ...(autoOnly ? { autoPrint: true } : {}), OR: [{ station: null }, ...(station ? [{ station }] : [])] }, orderBy: { createdAt: "asc" } });

/** Print a KOT on the printers routed to its station (first print once per printer; reprints audited). */
export async function printKot(ctx: AccessContext, kotId: string, input: z.input<typeof reprintSchema> = {}, db: PrismaClient = prisma) {
  const d = reprintSchema.parse(input);
  const { kot, data, timezone } = await kotData(db, ctx, kotId);
  const printers = d.printerId ? [await loadPrinter(db, ctx, d.printerId)] : await kotPrinters(db, ctx, kot.outletId, data.station, false);
  if (!printers.length) throw new ValidationError(`No kitchen printer is set up for ${data.station ?? "this kitchen"}`);
  const jobs = [];
  for (const printer of printers) {
    if (printer.outletId !== kot.outletId) throw new ValidationError("Printer is at another outlet");
    const first = `kot:${kot.id}:${printer.id}`;
    const original = await db.printJob.findUnique({ where: { organizationId_dedupeKey: { organizationId: ctx.organizationId, dedupeKey: first } } });
    const reprint = d.reprint && Boolean(original);
    const r = await runJob(db, ctx, { printer, kind: "KOT", dedupeKey: reprint ? `reprint:${randomUUID()}` : first, doc: kotDoc(data, kotColumns(printer), { reprint, reprintedAt: reprint ? timeLabel(new Date(), timezone) : undefined, doubleSize: printer.kotDoubleSize }), sourceType: "Kot", sourceId: kot.id, reprintOfId: reprint ? original!.id : undefined, reason: reprint ? d.reason : undefined });
    jobs.push({ ...jobView(r.job), duplicate: r.duplicate });
  }
  return jobs;
}

/**
 * Auto-print every KOT of an order that has not been printed yet on the
 * auto-print kitchen printers. Called AFTER the order transaction committed;
 * never throws (a printer problem is a FAILED job, not an order error).
 */
export async function autoPrintKots(ctx: AccessContext, orderId: string, db: PrismaClient = prisma): Promise<number> {
  try {
    const kots = await db.kot.findMany({ where: { orderId, organizationId: ctx.organizationId, status: { not: "CANCELLED" } }, select: { id: true, outletId: true } });
    let printed = 0;
    for (const k of kots) {
      let data: KotData;
      try {
        data = (await kotData(db, ctx, k.id)).data;
      } catch (e) {
        // Cancelled meanwhile (or gone): never print it; the other tickets of the order still print.
        log.warn("KOT skipped by auto-print", { event: "print_skipped", kotId: k.id, error: e });
        continue;
      }
      // Routed by the station the ticket prints (KOT-D6): the station record, else the lines' station.
      const printers = await kotPrinters(db, ctx, k.outletId, data.station, true);
      for (const printer of printers) {
        const r = await runJob(db, ctx, { printer, kind: "KOT", dedupeKey: `kot:${k.id}:${printer.id}`, doc: kotDoc(data, kotColumns(printer), { doubleSize: printer.kotDoubleSize }), sourceType: "Kot", sourceId: k.id });
        if (!r.duplicate) printed++;
      }
    }
    return printed;
  } catch (e) {
    log.error("auto KOT print failed", { event: "print_failed", orderId, error: e });
    return 0;
  }
}

/** The station a ticket's lines were sent to (createKOTsForOrder splits a send by OrderItem.station). */
function lineStation(k: { items: Array<{ orderItem: { station: string } | null }> }): string | null {
  return k.items.find((i) => i.orderItem)?.orderItem?.station ?? null;
}

/** First-print jobs that reached the printer (a VOID slip is due) vs. ones that never printed (stopped instead). */
const REACHED_PRINTER = ["PRINTING", "PRINTED", "SPOOLED", "SIMULATED"];

/**
 * VOID slips for an order's kitchen tickets that were cancelled after they were printed (V6 3b, KOT-D3): the kitchen
 * must not keep cooking what the paper told it to. Per cancelled ticket and printer:
 *  - its first print reached the printer: one VOID slip on that printer (dedupe key kotvoid:<kot>:<printer>, so a
 *    repeated call never prints a second one);
 *  - its first print never did (a Windows job still QUEUED, or a FAILED job waiting for its retry): that job is stopped
 *    instead (compare-and-set on its status), so the ticket cannot print after the cancellation; no VOID is needed;
 *  - it was never sent to a printer: nothing.
 * Called AFTER the cancelling transaction committed; never throws.
 */
export async function printKotVoids(ctx: AccessContext, orderId: string, db: PrismaClient = prisma): Promise<number> {
  try {
    const kots = await db.kot.findMany({ where: { orderId, organizationId: ctx.organizationId, status: "CANCELLED" }, select: { id: true } });
    let printed = 0;
    for (const k of kots) {
      const firsts = await db.printJob.findMany({ where: { organizationId: ctx.organizationId, kind: "KOT", sourceType: "Kot", sourceId: k.id, reprintOfId: null, dedupeKey: { startsWith: `kot:${k.id}:` } }, select: { id: true } });
      if (!firsts.length) continue;
      const ids = firsts.map((j) => j.id);
      await db.printJob.updateMany({ where: { organizationId: ctx.organizationId, id: { in: ids }, status: { in: ["QUEUED", "FAILED"] } }, data: { status: "FAILED", lastError: "Ticket cancelled before it printed", nextAttemptAt: null } });
      const reached = await db.printJob.findMany({ where: { organizationId: ctx.organizationId, id: { in: ids }, status: { in: REACHED_PRINTER } }, select: { printerId: true } });
      if (!reached.length) continue;
      const v = await kotData(db, ctx, k.id, { voided: true });
      for (const printerId of new Set(reached.map((j) => j.printerId))) {
        const printer = await db.printer.findUnique({ where: { id: printerId } });
        if (!printer || printer.organizationId !== ctx.organizationId || !printer.active) continue;
        const r = await runJob(db, ctx, { printer, kind: "KOT", dedupeKey: `kotvoid:${k.id}:${printerId}`, doc: kotVoidDoc(v.data, kotColumns(printer), { cancelledAt: timeLabel(v.kot.updatedAt, v.timezone), doubleSize: printer.kotDoubleSize }), sourceType: "KotVoid", sourceId: k.id, reason: "Ticket cancelled" });
        if (!r.duplicate) printed++;
      }
    }
    return printed;
  } catch (e) {
    log.error("KOT void print failed", { event: "print_failed", orderId, error: e });
    return 0;
  }
}

/**
 * VOID slip for ONE or more lines cancelled on a ticket that is still being made (owner decision 2026-11-28: a manager
 * may remove an item until the kitchen starts it). The slip lists only the cancelled lines, on the printers that already
 * printed the ticket (dedupe key kotline:<ticket>:<lines>:<printer>, so a repeat never prints twice). If the ticket's
 * first print never reached a printer (a Windows job still queued, or a failed job waiting for its retry), that job
 * is stopped, because it still holds the old text, and `reprintNeeded` is true: reprint the ticket (the cancelled line
 * is left off a reprint). Called AFTER the cancelling transaction committed; never throws.
 */
export async function printKotLineVoid(ctx: AccessContext, kotId: string, kotItemIds: string[], db: PrismaClient = prisma): Promise<{ slips: number; reprintNeeded: boolean }> {
  try {
    const firsts = await db.printJob.findMany({ where: { organizationId: ctx.organizationId, kind: "KOT", sourceType: "Kot", sourceId: kotId, reprintOfId: null, dedupeKey: { startsWith: `kot:${kotId}:` } }, select: { id: true } });
    if (!firsts.length) return { slips: 0, reprintNeeded: false };
    const ids = firsts.map((j) => j.id);
    await db.printJob.updateMany({ where: { id: { in: ids }, organizationId: ctx.organizationId, status: { in: ["QUEUED", "FAILED"] } }, data: { status: "FAILED", lastError: "Ticket changed before it printed", nextAttemptAt: null } });
    const reached = await db.printJob.findMany({ where: { id: { in: ids }, organizationId: ctx.organizationId, status: { in: REACHED_PRINTER } }, select: { printerId: true } });
    const stopped = ids.length > 0 && (await db.printJob.count({ where: { id: { in: ids }, organizationId: ctx.organizationId, status: "FAILED", lastError: "Ticket changed before it printed" } })) > 0;
    let slips = 0;
    if (reached.length) {
      const v = await kotData(db, ctx, kotId, { voided: true, onlyKotItemIds: kotItemIds });
      const key = [...kotItemIds].sort().join("+");
      for (const printerId of new Set(reached.map((j) => j.printerId))) {
        const printer = await db.printer.findFirst({ where: { id: printerId, organizationId: ctx.organizationId } });
        if (!printer || printer.organizationId !== ctx.organizationId || !printer.active) continue;
        const r = await runJob(db, ctx, { printer, kind: "KOT", dedupeKey: `kotline:${kotId}:${key}:${printerId}`, doc: kotVoidDoc(v.data, kotColumns(printer), { cancelledAt: timeLabel(new Date(), v.timezone), doubleSize: printer.kotDoubleSize }), sourceType: "KotVoid", sourceId: kotId, reason: "Item cancelled before cooking" });
        if (!r.duplicate) slips++;
      }
    }
    return { slips, reprintNeeded: stopped };
  } catch (e) {
    log.error("KOT line void print failed", { event: "print_failed", kotId, error: e });
    return { slips: 0, reprintNeeded: false };
  }
}

/**
 * Print the paid order's receipt automatically on the receipt printers that opted in (`autoReceipt`). Once per order
 * per printer, ever (a repeated settle / retry finds the existing job). Called AFTER the payment committed; never throws.
 */
export async function autoPrintReceipt(ctx: AccessContext, orderId: string, db: PrismaClient = prisma): Promise<number> {
  try {
    const order = await db.order.findUnique({ where: { id: orderId }, select: { organizationId: true, outletId: true } });
    if (!order || order.organizationId !== ctx.organizationId) return 0;
    const printers = await db.printer.findMany({ where: { organizationId: ctx.organizationId, outletId: order.outletId, role: { in: RECEIPT_ROLES }, active: true, autoReceipt: true }, orderBy: { createdAt: "asc" } });
    if (!printers.length) return 0;
    const bill = await getOrderBill(db, ctx, orderId);
    let printed = 0;
    for (const printer of printers) {
      const doc = receiptDoc(bill, receiptColumns(printer), { at: billStamp(bill), template: await receiptTemplateFor(db, ctx, orderId, printer) });
      // The same first-print key as "Send to printer" (printReceipt): the automatic bill IS the first print, so a
      // cashier who also presses Send to printer is told it was already sent (Reprint, with a reason, for a copy)
      // instead of getting a second paper bill; and a bill printed by hand first is not printed again by the hook.
      const r = await runJob(db, ctx, { printer, kind: "RECEIPT", dedupeKey: `receipt:${orderId}:${printer.id}`, doc, sourceType: "Order", sourceId: orderId });
      if (!r.duplicate) printed++;
    }
    return printed;
  } catch (e) {
    log.error("auto receipt print failed", { event: "print_failed", orderId, error: e });
    return 0;
  }
}

/**
 * "KOT & Print" (Owner, 2026-11-22): when an order is sent to the kitchen, its bill prints on the receipt printers
 * that opted in (`autoBill`), right after the kitchen tickets. The bill is the proforma one (amount still due).
 *
 * Same first-print key as "Print bill" (printReceipt): one bill per amount, so pressing Print bill afterwards says
 * "already sent" instead of printing a second paper, and sending more food later (a new total) prints the updated
 * bill. An order that is already fully paid (a prepaid QR order) prints its receipt through autoPrintReceipt instead.
 * Never throws: printing must not fail the send.
 */
export async function autoPrintBillOnSend(ctx: AccessContext, orderId: string, db: PrismaClient = prisma): Promise<number> {
  try {
    const order = await db.order.findUnique({ where: { id: orderId }, select: { organizationId: true, outletId: true } });
    if (!order || order.organizationId !== ctx.organizationId) return 0;
    const printers = await db.printer.findMany({ where: { organizationId: ctx.organizationId, outletId: order.outletId, role: { in: RECEIPT_ROLES }, active: true, autoBill: true }, orderBy: { createdAt: "asc" } });
    if (!printers.length) return 0;
    const bill = await getOrderBill(db, ctx, orderId);
    if (bill.kind === "RECEIPT") return 0;
    let printed = 0;
    for (const printer of printers) {
      const doc = receiptDoc(bill, receiptColumns(printer), { at: billStamp(bill), template: await receiptTemplateFor(db, ctx, orderId, printer) });
      const r = await runJob(db, ctx, { printer, kind: "RECEIPT", dedupeKey: `bill:${orderId}:${printer.id}:${bill.paid}:${bill.total}`, doc, sourceType: "Order", sourceId: orderId });
      if (!r.duplicate) printed++;
    }
    return printed;
  } catch (e) {
    log.error("auto bill print failed", { event: "print_failed", orderId, error: e });
    return 0;
  }
}

/** The job's document rendered again from its source, so a retry shows current data. */
async function renderAgain(db: PrismaClient, ctx: AccessContext, job: { kind: string; sourceType: string | null; sourceId: string | null; reprintOfId: string | null; printer: PrinterRow }): Promise<Doc> {
  if (job.kind === "RECEIPT" && job.sourceType === "Payment" && job.sourceId) {
    const ack = await getPaymentAck(db, ctx, job.sourceId);
    return paymentAckDoc(ack, receiptColumns(job.printer), { reprint: Boolean(job.reprintOfId), timeLabel: timeLabel(ack.payment.at, ack.restaurant.timezone) });
  }
  if (job.kind === "RECEIPT" && job.sourceId) {
    const bill = await getOrderBill(db, ctx, job.sourceId);
    return receiptDoc(bill, receiptColumns(job.printer), { reprint: Boolean(job.reprintOfId), at: billStamp(bill), template: await receiptTemplateFor(db, ctx, job.sourceId, job.printer) });
  }
  if (job.kind === "KOT" && job.sourceType === "KotVoid" && job.sourceId) {
    const v = await kotData(db, ctx, job.sourceId, { voided: true });
    return kotVoidDoc(v.data, kotColumns(job.printer), { cancelledAt: timeLabel(v.kot.updatedAt, v.timezone), doubleSize: job.printer.kotDoubleSize });
  }
  // A cancelled ticket refuses (kotData): a retry never sends a cancelled dish to the kitchen.
  if (job.kind === "KOT" && job.sourceId) return kotDoc((await kotData(db, ctx, job.sourceId)).data, kotColumns(job.printer), { reprint: Boolean(job.reprintOfId), doubleSize: job.printer.kotDoubleSize });
  if (job.kind === "TEST") return testDoc(job.printer.name, receiptColumns(job.printer), new Date().toISOString());
  // The day summary: "<outletId>:<YYYY-MM-DD>", rendered again from the recorded data (figures as they are now).
  if (job.kind === "REPORT" && job.sourceType === "DaySummary" && job.sourceId) {
    const [outletId, businessDate] = job.sourceId.split(":");
    const s = await daySalesSummary(db, ctx, { outletId, businessDate });
    return daySummaryDoc(s, receiptColumns(job.printer), { printedAt: stamp(new Date(), await outletTimeZoneOf(db, ctx, outletId)), reprint: true });
  }
  return [];
}

const outletTimeZoneOf = async (db: PrismaClient, ctx: AccessContext, outletId: string) => (await db.outlet.findFirstOrThrow({ where: { id: outletId, organizationId: ctx.organizationId }, select: { timezone: true } })).timezone;

/**
 * Print the day sales summary on the outlet's receipt printer (Owner request 2026-11-22), silently like a bill.
 * Every press prints (a summary is often printed again at close); reports.view at the outlet (daySalesSummary).
 */
export async function printDaySummary(ctx: AccessContext, input: { outletId?: unknown; businessDate?: unknown; printerId?: unknown }, db: PrismaClient = prisma) {
  const d = z.object({ outletId: z.string().min(1), businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), printerId: z.string().min(1).optional() }).strict().parse(input);
  const s = await daySalesSummary(db, ctx, { outletId: d.outletId, businessDate: d.businessDate });
  const printer = d.printerId
    ? await loadPrinter(db, ctx, d.printerId)
    : await db.printer.findFirst({ where: { organizationId: ctx.organizationId, outletId: d.outletId, role: { in: RECEIPT_ROLES }, active: true }, orderBy: { createdAt: "asc" } });
  if (!printer || printer.outletId !== d.outletId) throw new ValidationError("No receipt printer is set up at this outlet");
  const doc = daySummaryDoc(s, receiptColumns(printer), { printedAt: stamp(new Date(), await outletTimeZoneOf(db, ctx, d.outletId)) });
  const r = await runJob(db, ctx, { printer, kind: "REPORT", dedupeKey: `report:day:${d.outletId}:${s.businessDate}:${randomUUID()}`, doc, sourceType: "DaySummary", sourceId: `${d.outletId}:${s.businessDate}` });
  return { ...jobView(r.job), duplicate: r.duplicate, businessDate: s.businessDate };
}

/**
 * Automatic retries of failed network prints that are due (networkRetryAt). Each job is claimed by a compare-and-set
 * so two ticks never send it twice; the document is rendered again (a cancelled ticket is not printed). Never throws.
 */
export async function retryDuePrintJobs(db: PrismaClient = prisma, now = new Date()): Promise<{ retried: number }> {
  // tenant-scope: system job across restaurants; each job is then handled in its own restaurant's context
  const due = await db.printJob.findMany({ where: { status: "FAILED", nextAttemptAt: { lte: now }, printer: { transport: { not: "WINDOWS" } } }, include: { printer: true }, orderBy: { nextAttemptAt: "asc" }, take: 20 });
  let retried = 0;
  for (const job of due) {
    // tenant-scope: the job row was read in this system pass; its id is the key
    const claim = await db.printJob.updateMany({ where: { id: job.id, status: "FAILED", attempts: job.attempts, nextAttemptAt: job.nextAttemptAt }, data: { nextAttemptAt: null } });
    if (claim.count !== 1) continue;
    const ctx = systemContext(job.organizationId, [job.outletId]);
    try {
      const doc = await renderAgain(db, ctx, job);
      await send(db, ctx, job, job.printer, bytes(doc, { cut: true, kickDrawer: false, doubleStrike: job.kind === "KOT" }));
      retried++;
    } catch (e) {
      // The source refuses (for example the ticket was cancelled meanwhile): it stays failed, with the reason.
      // tenant-scope: the job row was read in this system pass; its id is the key
      await db.printJob.update({ where: { id: job.id }, data: { lastError: e instanceof Error ? e.message.slice(0, 300) : "Could not print again" } });
      log.warn("automatic print retry skipped", { event: "print_retry_skipped", jobId: job.id, error: e });
    }
  }
  return { retried };
}

/** Retry a FAILED job (bounded). Re-renders from the source so the paper shows current data. */
export async function retryPrintJob(ctx: AccessContext, jobId: string, db: PrismaClient = prisma) {
  const job = await db.printJob.findUnique({ where: { id: jobId }, include: { printer: true } });
  if (!job || job.organizationId !== ctx.organizationId) throw new NotFoundError("Print job not found");
  assertOutletAccess(ctx, job.outletId);
  if (!can(ctx, "outlet.manage", job.outletId) && !can(ctx, job.kind === "DRAWER" ? "payment.take" : "order.view", job.outletId)) throw new ForbiddenError("Missing permission to retry this print");
  if (job.status !== "FAILED") throw new ValidationError(`Only failed jobs can be retried (this one is ${job.status})`);
  if (job.attempts >= MAX_PRINT_ATTEMPTS) throw new ValidationError(`Gave up after ${MAX_PRINT_ATTEMPTS} attempts — check the printer, then print again`);
  const doc = await renderAgain(db, ctx, job);
  if (job.printer.transport === "WINDOWS") {
    // Back in the queue for RESTORA Desktop. Only the caller that moves the unchanged FAILED row re-queues it.
    const now = new Date();
    const moved = await db.printJob.updateMany({ where: { organizationId: ctx.organizationId, id: job.id, status: "FAILED", attempts: job.attempts }, data: { status: "QUEUED", html: windowsPage(job.printer, doc, job.kind), content: plain(doc), nextAttemptAt: now, claimedAt: null } });
    if (moved.count !== 1) throw new ValidationError("This print job changed meanwhile; refresh the print queue");
    await db.$transaction((tx) => writeAudit(tx, ctx, { action: "PRINT", entityType: "PrintJob", entityId: job.id, outletId: job.outletId, after: { kind: job.kind, printer: job.printer.name, status: "QUEUED", retry: true, attempt: job.attempts + 1 } }));
    return jobView(await db.printJob.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: job.id } }));
  }
  const updated = await send(db, ctx, job, job.printer, bytes(doc, { cut: job.kind !== "DRAWER", kickDrawer: job.kind === "DRAWER", doubleStrike: job.kind === "KOT" }));
  return jobView(updated);
}

export async function testPrint(ctx: AccessContext, printerId: string, db: PrismaClient = prisma) {
  const printer = await loadPrinter(db, ctx, printerId);
  assertCan(ctx, "outlet.manage", printer.outletId);
  const r = await runJob(db, ctx, { printer, kind: "TEST", dedupeKey: `test:${randomUUID()}`, doc: testDoc(printer.name, receiptColumns(printer), new Date().toISOString()) });
  return jobView(r.job);
}

export async function listPrintJobs(db: PrismaClient, ctx: AccessContext, input: { outletId: string; status?: string; orderId?: string; take?: number }) {
  const f = z.object({ outletId: z.string().min(1), status: z.enum(["QUEUED", "PRINTING", "PRINTED", "SPOOLED", "SIMULATED", "FAILED"]).optional(), orderId: z.string().min(1).max(64).optional(), take: z.coerce.number().int().min(1).max(200).default(50) }).parse(input);
  await assertOutletInOrg(db, ctx, f.outletId);
  if (!can(ctx, "outlet.manage", f.outletId) && !can(ctx, "order.view", f.outletId)) throw new ForbiddenError("Missing permission to view print jobs");
  // `orderId`: the jobs of one order's bill (the POS payment dialog follows its automatic bill print).
  const rows = await db.printJob.findMany({ where: { organizationId: ctx.organizationId, outletId: f.outletId, ...(f.status ? { status: f.status } : {}), ...(f.orderId ? { sourceType: "Order", sourceId: f.orderId } : {}) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: f.take });
  return rows.map(jobView);
}

// ---------------- cash drawer ----------------

/**
 * Open (kick) the cash drawer wired to the outlet's drawer printer. The drawer
 * movement / payment it accompanies is already committed — a hardware failure
 * is recorded on the job and returned, never rolled into the money records.
 */
export async function kickCashDrawer(ctx: AccessContext, input: { outletId: string; reason: string }, db: PrismaClient = prisma) {
  const d = z.object({ outletId: z.string().min(1), reason: z.string().trim().min(3).max(120) }).parse(input);
  await assertOutletInOrg(db, ctx, d.outletId);
  assertCan(ctx, "payment.take", d.outletId);
  const printer = await db.printer.findFirst({ where: { organizationId: ctx.organizationId, outletId: d.outletId, cashDrawer: true, active: true, transport: { not: "WINDOWS" } }, orderBy: { createdAt: "asc" } });
  if (!printer) return { kicked: false as const, reason: "No cash drawer is connected at this outlet" };
  const r = await runJob(db, ctx, { printer, kind: "DRAWER", dedupeKey: `drawer:${randomUUID()}`, doc: [], cut: false, kick: true, reason: d.reason });
  return { kicked: r.job.status === "PRINTED" || r.job.status === "SIMULATED", simulated: r.job.status === "SIMULATED", job: jobView(r.job) };
}

/** Drawer kick after a committed cash event. Never throws; no drawer configured = no-op. */
export async function kickDrawerAfter(ctx: AccessContext, outletId: string, reason: string, db: PrismaClient = prisma) {
  try {
    if (!can(ctx, "payment.take", outletId)) return;
    await kickCashDrawer(ctx, { outletId, reason }, db);
  } catch (e) {
    log.error("cash drawer kick failed", { event: "drawer_failed", outletId, error: e });
  }
}

// ---------------- RESTORA Desktop: Windows printers ----------------
// Called only by the desktop app's print agent (api/desktop/print-agent, authenticated with the per-launch token
// the desktop app gave this server). No user context: the jobs were authorized when they were queued.

export type WindowsJobClaim = { id: string; kind: string; printerName: string; html: string };

/**
 * Take the Windows jobs that are due: new ones (QUEUED) and automatic retries (FAILED with a retry time), within
 * WINDOWS_AUTO_PRINT_WINDOW_MS, oldest first. Each claim is a compare-and-set to PRINTING, so a job is handed out once.
 */
/** A print station (or any caller) may be limited to one outlet; without a scope the desktop agent sees every outlet of its server. */
export type PrintScope = { outletId: string };

export async function claimWindowsJobs(db: PrismaClient = prisma, now = new Date(), limit = 5, scope?: PrintScope): Promise<WindowsJobClaim[]> {
  const since = new Date(now.getTime() - WINDOWS_AUTO_PRINT_WINDOW_MS);
  const due = await db.printJob.findMany({
    where: { status: { in: ["QUEUED", "FAILED"] }, nextAttemptAt: { gte: since, lte: now }, attempts: { lt: MAX_PRINT_ATTEMPTS }, printer: { transport: "WINDOWS", active: true }, ...(scope ? { outletId: scope.outletId } : {}) },
    include: { printer: { select: { windowsPrinterName: true } } },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
  const claimed: WindowsJobClaim[] = [];
  for (const j of due) {
    // tenant-scope: a job just loaded from this outlet's Windows queue above (compare-and-set on its own id)
    const c = await db.printJob.updateMany({ where: { id: j.id, status: j.status, attempts: j.attempts, nextAttemptAt: j.nextAttemptAt }, data: { status: "PRINTING", claimedAt: now, nextAttemptAt: null } });
    if (c.count !== 1) continue;
    if (!j.html || !j.printer.windowsPrinterName) {
      await finishWindowsJob(db, j.id, { ok: false, error: "Nothing to print (the printer has no Windows printer name)", retryable: false }, now);
      continue;
    }
    claimed.push({ id: j.id, kind: j.kind, printerName: j.printer.windowsPrinterName, html: j.html });
  }
  return claimed;
}

export const windowsResultSchema = z.discriminatedUnion("ok", [
  z.object({ jobId: z.string().min(1).max(64), ok: z.literal(true), simulated: z.boolean().default(false) }).strict(),
  /** retryable: the desktop app is sure nothing reached Windows (printer not listed, page not loaded, print refused). */
  z.object({ jobId: z.string().min(1).max(64), ok: z.literal(false), error: z.string().trim().min(1).max(300), retryable: z.boolean() }).strict(),
]);

export type WindowsJobResult = { ok: true; simulated?: boolean } | { ok: false; error: string; retryable: boolean };

/** Record what the desktop app reports for a job it claimed. A report for a job that is not PRINTING is ignored. */
export async function finishWindowsJob(db: PrismaClient, jobId: string, r: WindowsJobResult, now = new Date(), scope?: PrintScope) {
  // tenant-scope: the reporting station's outlet is checked right below: another outlet's job is ignored
  const job = await db.printJob.findUnique({ where: { id: jobId }, include: { printer: true } });
  if (!job || job.status !== "PRINTING") return { recorded: false as const };
  // A station may only report on its own outlet's jobs; another outlet's job is ignored, as an unknown job is.
  if (scope && job.outletId !== scope.outletId) return { recorded: false as const };
  const attempts = job.attempts + 1;
  const status = r.ok ? (r.simulated ? "SIMULATED" : "SPOOLED") : "FAILED";
  const retryAt = !r.ok && r.retryable && attempts < MAX_PRINT_ATTEMPTS ? new Date(now.getTime() + WINDOWS_RETRY_DELAYS_MS[Math.min(attempts, WINDOWS_RETRY_DELAYS_MS.length) - 1]) : null;
  const error = r.ok ? null : (r.error ?? "Print failed").slice(0, 300);
  // tenant-scope: the job loaded and outlet-checked above
  const done = await db.printJob.updateMany({ where: { id: jobId, status: "PRINTING" }, data: { status, attempts, lastError: error, nextAttemptAt: retryAt } });
  if (done.count !== 1) return { recorded: false as const };
  // tenant-scope: the printer of the job loaded and outlet-checked above
  await db.printer.update({ where: { id: job.printerId }, data: r.ok ? { lastStatus: "UNKNOWN", lastError: null, lastSeenAt: now } : { lastStatus: "OFFLINE", lastError: error } });
  if (!r.ok) {
    inc("restora_integration_failures_total", { kind: "print" });
    log.warn("print job failed", { event: "print_failed", jobId, kind: job.kind, printerId: job.printerId, attempt: attempts, error, retryAt });
    if (!retryAt) await notifyPrintGaveUp(db, job, job.printer.name);
  }
  const ctx = systemContext(job.organizationId, [job.outletId]);
  await db.$transaction((tx) => writeAudit(tx, ctx, { action: "PRINT", entityType: "PrintJob", entityId: jobId, outletId: job.outletId, after: { kind: job.kind, printer: job.printer.name, status, attempt: attempts, source: job.sourceType ? `${job.sourceType}:${job.sourceId}` : null, reprintOf: job.reprintOfId, error, retryAt } }));
  return { recorded: true as const, status };
}

/**
 * Jobs the desktop app had taken but never reported (it stopped mid-print): FAILED, outcome unknown, no automatic
 * retry (it may have printed). The desktop app calls this when it starts (every PRINTING job is then orphaned); the
 * maintenance worker calls it with a cutoff.
 */
export async function failInterruptedWindowsJobs(db: PrismaClient = prisma, claimedBefore?: Date) {
  // tenant-scope: the local print agent's own jobs on this install (the desktop app at start, or the maintenance worker)
  const r = await db.printJob.updateMany({ where: { status: "PRINTING", ...(claimedBefore ? { claimedAt: { lt: claimedBefore } } : {}) }, data: { status: "FAILED", lastError: WINDOWS_OUTCOME_UNKNOWN, nextAttemptAt: null, attempts: { increment: 1 } } });
  if (r.count) log.warn("interrupted Windows print jobs", { event: "print_interrupted", count: r.count });
  return r.count;
}
