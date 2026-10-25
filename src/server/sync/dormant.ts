/**
 * Desktop side, Cloud Sync switched off (lib/edition.ts): what an earlier link left behind.
 *
 * Switching the feature off never revokes, deletes or rewrites anything. A computer that was linked keeps its
 * CloudLink row and any queued staff actions exactly as they were; this only finds them so start-up can say so
 * (re-enabling Cloud Sync, docs/archived-features.md, is what drains or disconnects them).
 */
import { desktopSync } from "@/server/sync/desktopDb";

export type DormantSync = { linked: number; pending: number; attention: number };

export async function dormantSyncState(db: object): Promise<DormantSync> {
  const d = desktopSync(db);
  const [linked, pending, attention] = await Promise.all([
    d.cloudLink.count(),
    d.syncOperation.count({ where: { status: "PENDING" } }),
    d.syncOperation.count({ where: { status: "CONFLICT" } }),
  ]);
  return { linked, pending, attention };
}

/** The start-up warning, or null when nothing was left behind. */
export function dormantSyncWarning(s: DormantSync): string | null {
  if (!s.linked && !s.pending && !s.attention) return null;
  return `Cloud Sync is switched off in RESTORA Desktop, but this computer still has ${s.linked} cloud link(s), ${s.pending} queued and ${s.attention} conflicting sync operation(s). Nothing was sent, revoked or deleted; re-enable Cloud Sync to resume or disconnect (docs/archived-features.md).`;
}
