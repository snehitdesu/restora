/**
 * Names for messages that staff read (OPS-M1). An error raised while receiving goods, moving stock, counting or
 * wasting must say WHICH material is wrong in words the store keeper recognises, never a database id: the screen shows
 * the message as-is (src/lib/api/client describeError), and "Receiving 12 of material cmw4k…x exceeds…" cannot be
 * matched to a line on the delivery note. The same rule is applied to anomaly and notification texts (OBS-V6-02,
 * OPS-N1).
 *
 * Looked up only on the error path (one indexed read), always scoped to the caller's organization: an id from
 * another organization yields the "unknown" wording, never that organization's material name.
 */
import type { AccessContext } from "@/server/db/scope";
import type { Client } from "@/server/services/_workflow";

/** Shown when the id does not name one of this organization's materials. */
export const UNKNOWN_MATERIAL = "a material that is not in your materials list";

/** The material's name, quoted, for a staff-facing message ("Basmati rice"), or UNKNOWN_MATERIAL. */
export async function materialName(db: Client, ctx: Pick<AccessContext, "organizationId">, materialId: string): Promise<string> {
  const m = await db.material.findFirst({ where: { id: materialId, organizationId: ctx.organizationId }, select: { name: true } });
  const name = m?.name.trim();
  return name ? `"${name}"` : UNKNOWN_MATERIAL;
}
