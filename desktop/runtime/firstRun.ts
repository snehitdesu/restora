/**
 * First-run setup of a RESTORA Desktop database (dbtool `bootstrap`).
 *
 *  1. bootstrapOwner: the organization, first outlet and Owner (refuses unless the database is empty).
 *  2. The Coders' Cafe data (services/codersCafeData.ts; on by default in the wizard), as the new Owner (audited under
 *     their name). The restaurant already exists at this point: a failed import is reported and never undoes setup
 *     (the menu/recipe part is all or nothing; opening stock is replay-safe). A successful import also completes setup
 *     (services/setup.ts, audited as the Owner), so the Owner is not sent to onboarding; without the data, onboarding stays.
 *  3. The Owner's offline recovery codes (auth/recoveryCodes.ts), shown once by the wizard. An offline desktop has no
 *     working email, and a counter computer's Windows account is usually shared with staff, so there is no safe
 *     "reset the owner on this machine" button. The codes are the one way back in without a second owner, and
 *     issuing them here means the Owner never starts without them. A failure leaves setup done; the dashboard keeps
 *     asking for codes until a set exists (recoverySetupGaps).
 *
 * The codes are returned to the wizard only; nothing here logs them.
 */
import type { PrismaClient } from "@prisma/client";
import { bootstrapOwner } from "@/server/services/bootstrap";
import { buildAccessContext } from "@/server/auth/context";
import { importCodersCafeData } from "@/server/services/codersCafeData";
import { completeSetup } from "@/server/services/setup";
import { generateRecoveryCodes } from "@/server/auth/recoveryCodes";

const lastLine = (e: unknown) => ((e as Error)?.message ?? String(e)).split("\n").filter(Boolean).slice(-1)[0] ?? "failed";

export type FirstRunResult = {
  organizationId: string;
  outletId: string;
  ownerEmail: string;
  starter: { items: number; tablesCreated: string[] } | { error: string } | null;
  /** True only when the starter menu imported and setup was then completed (owner goes to the dashboard, not /setup). */
  setupCompleted: boolean;
  /** The Owner's recovery codes (XXXX-XXXX-XXXX-XXXX), or the reason none were issued. */
  recovery: { codes: string[] } | { error: string };
};

export async function runFirstRun(db: PrismaClient, input: unknown, opts: { starterMenu?: boolean } = {}): Promise<FirstRunResult> {
  const r = await bootstrapOwner(db, input as never);
  let starter: FirstRunResult["starter"] = null;
  let setupCompleted = false;
  if (opts.starterMenu === true) {
    try {
      const ctx = await buildAccessContext(db, r.ownerId);
      // The owner's Coders' Cafe data (services/codersCafeData.ts): menu, recipes, ingredients, packaging,
      // suppliers, tables and the 31/10/26 opening stock. The menu/recipe part is one transaction; opening stock
      // follows and is replay-safe, so a failure there leaves setup open and a rerun finishes it.
      const s = await importCodersCafeData(ctx, { outletId: r.outletId }, db);
      // Opening stock is reported line by line (never thrown): any line not posted leaves setup open, as before.
      const stock = s.report.records.openingStock;
      if (stock.conflicts.length || stock.failed.length) throw new Error(`Opening stock not posted: ${[...stock.conflicts, ...stock.failed].join("; ")}`);
      starter = { items: s.menuItems, tablesCreated: s.tablesCreated };
      // The restaurant now has its full menu and tables, so onboarding would only lead to a menu import that refuses
      // a non-empty menu. Complete setup through the normal, audited owner action. If that fails the owner simply
      // gets onboarding (and its "complete" step) as without the data.
      try {
        setupCompleted = (await completeSetup(ctx, db)).setupCompleted;
      } catch {
        setupCompleted = false;
      }
    } catch (e) {
      starter = { error: lastLine(e) };
    }
  }
  let recovery: FirstRunResult["recovery"];
  try {
    recovery = { codes: (await generateRecoveryCodes(db, r.ownerId, { userAgent: "RESTORA Desktop setup" })).codes };
  } catch (e) {
    recovery = { error: lastLine(e) };
  }
  return { organizationId: r.organizationId, outletId: r.outletId, ownerEmail: r.ownerEmail, starter, setupCompleted, recovery };
}
