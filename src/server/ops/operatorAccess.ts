/**
 * Support access to a restaurant's data (must-do: controls and an audit trail for support staff). RESTORA staff never
 * sign in to a restaurant's account. Support work on a restaurant's data goes through an operator command, and every
 * such command that reads or writes one restaurant's records must:
 *   - state why (OPERATOR_REASON, at least 10 characters), or it does nothing;
 *   - leave an OPERATOR_ACCESS row in that restaurant's audit history (append-only: it cannot be removed later), with
 *     the command and the reason, never the data it touched;
 *   - tell the restaurant's owners and admins (a SUPPORT_ACCESS notification, linked to the audit history).
 * Commands that only count across restaurants (scripts/ops/platform-health.ts) read no restaurant's records.
 */
import type { PrismaClient } from "@prisma/client";
import { systemContext } from "@/server/auth/context";
import { writeAudit } from "@/server/audit/log";
import { createNotificationTx } from "@/server/services/notifications";

export const MIN_REASON = 10;

/** The reason from the environment, or an error message saying what to set. */
export function operatorReason(env: Record<string, string | undefined> = process.env): { reason: string } | { error: string } {
  const reason = env.OPERATOR_REASON?.trim() ?? "";
  if (reason.length < MIN_REASON) return { error: `set OPERATOR_REASON to why you are touching this restaurant's data (at least ${MIN_REASON} characters, e.g. "Owner asked by phone on 1 Dec to import their guest list")` };
  return { reason: reason.slice(0, 300) };
}

export async function recordOperatorAccess(db: PrismaClient, organizationId: string, input: { tool: string; reason: string; writes: boolean }) {
  const ctx = systemContext(organizationId);
  await db.$transaction(async (tx) => {
    await writeAudit(tx, ctx, { action: "OPERATOR_ACCESS", entityType: "Organization", entityId: organizationId, after: { tool: input.tool, reason: input.reason, writes: input.writes } });
    await createNotificationTx(tx, ctx, {
      type: "SUPPORT_ACCESS",
      title: input.writes ? "RESTORA support changed data in your workspace" : "RESTORA support looked at data in your workspace",
      body: `Reason given: ${input.reason}. It is recorded in your audit history.`,
    });
  });
}
