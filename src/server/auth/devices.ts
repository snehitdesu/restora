/**
 * Linked-desktop credentials of a user, ended together with that user's sessions (AUTH-02,
 * docs/security/AUTHENTICATION_SECURITY_AUDIT.md).
 *
 * A device credential (CloudDevice, issued by server/sync/device.ts when a manager links a desktop) is a bearer secret
 * that outlives sessions: 90 days, no idle timeout. When an account is taken back after a suspected compromise (reset
 * link, recovery code, support-assisted recovery), an attacker may hold one, so every ACTIVE credential the user enrolled
 * is revoked in the SAME transaction as the password change and the session revocation: either all of it happens or
 * none of it. A revoked row is kept (status REVOKED, revokedAt, revokedById) as history; the router refuses it at once
 * (resolveFromDeviceToken reads the status on every request). Re-linking the desktop afterwards is the normal
 * pairing / enrolment flow and issues a new credential.
 *
 * Core module on purpose: the recovery flows run on RESTORA Desktop too, which never loads the Cloud Sync device code
 * (lib/edition.ts); the CloudDevice table exists in both schemas (on a desktop it simply has no rows).
 */
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

export type DeviceRevocationReason = "password_reset" | "recovery_code" | "assisted_recovery";

/**
 * Revoke every ACTIVE device credential enrolled by `userId` in `organizationId`, inside the caller's transaction.
 * Expired and already revoked rows are left as they are. One audit row per revoked device (its id and outlet, the
 * reason; never the credential or its hash). Returns how many were revoked.
 */
export async function revokeUserDevicesTx(
  tx: Tx,
  input: { organizationId: string; userId: string; reason: DeviceRevocationReason; actorId?: string | null; at?: Date; ip?: string; userAgent?: string },
): Promise<number> {
  const at = input.at ?? new Date();
  const active = await tx.cloudDevice.findMany({ where: { organizationId: input.organizationId, enrolledById: input.userId, status: "ACTIVE" }, select: { id: true, outletId: true } });
  if (!active.length) return 0;
  const res = await tx.cloudDevice.updateMany({
    where: { organizationId: input.organizationId, enrolledById: input.userId, status: "ACTIVE", id: { in: active.map((d) => d.id) } },
    data: { status: "REVOKED", revokedAt: at, revokedById: input.actorId ?? input.userId },
  });
  for (const d of active) {
    await tx.auditLog.create({
      data: {
        organizationId: input.organizationId,
        outletId: d.outletId,
        actorId: input.actorId ?? input.userId,
        action: "UPDATE",
        entityType: "CloudDevice",
        entityId: d.id,
        after: JSON.stringify({ status: "REVOKED", reason: input.reason }),
        ip: input.ip,
        userAgent: input.userAgent,
      },
    });
  }
  return res.count;
}
