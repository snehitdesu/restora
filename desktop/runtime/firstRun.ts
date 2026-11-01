/**
 * First-run setup of a RESTORA Desktop database (dbtool `bootstrap`).
 *
 *  1. bootstrapOwner: the organization, first outlet and Owner (refuses unless the database is empty).
 *  2. Optionally the Coders' Cafe starter menu, as the new Owner (audited under their name). The restaurant already
 *     exists at this point: a failed import is reported, never undoes setup, and can be retried from Menu, Items
 *     (the import only runs into an empty menu). A successful import also completes setup (services/setup.ts,
 *     audited as the Owner), so the Owner is not sent to onboarding; without the menu, onboarding stays.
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
import { importCodersCafeStarter } from "@/server/services/starterMenu";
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
      const s = await importCodersCafeStarter(ctx, { outletId: r.outletId }, db);
      starter = { items: s.items, tablesCreated: s.tablesCreated };
      // The import is one transaction (all or nothing): the restaurant now has a full menu and tables, so onboarding
      // would only lead to a menu import that refuses a non-empty menu. Complete setup through the normal, audited
      // owner action. If that fails the owner simply gets onboarding (and its "complete" step) as without a menu.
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
