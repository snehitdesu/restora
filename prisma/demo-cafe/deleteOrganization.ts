/**
 * Delete every row of one organization (used to rebuild the sample café and by the public demo's nightly reset).
 *
 * It lives here, not in prisma/coders-cafe/seed.ts, because the hosted upload ships this folder but never the real
 * café's files (deploy/antideploy/build-upload.mjs). prisma/coders-cafe/seed.ts re-exports it for its own callers.
 */
import { Prisma, type PrismaClient } from "@prisma/client";

const SPECIAL: Record<string, (orgId: string) => Record<string, unknown>> = {
  // Models without their own organizationId column: scoped through their parent.
  Session: (orgId) => ({ user: { organizationId: orgId } }),
  KotItem: (orgId) => ({ kot: { organizationId: orgId } }),
  OrderItemModifier: (orgId) => ({ orderItem: { organizationId: orgId } }),
  MenuItemModifierGroup: (orgId) => ({ menuItem: { organizationId: orgId } }),
};

function delegate(db: PrismaClient, model: string) {
  return (db as unknown as Record<string, { deleteMany(args: unknown): Promise<{ count: number }> }>)[model.charAt(0).toLowerCase() + model.slice(1)];
}

/**
 * Delete every row of one organization. Models are deleted in passes: a pass
 * that hits a foreign-key restriction is retried after its dependants are gone,
 * so the order follows the schema without a hand-maintained list.
 */
export async function deleteOrganizationData(db: PrismaClient, organizationId: string): Promise<void> {
  const models = Prisma.dmmf.datamodel.models
    .filter((m) => m.name !== "Organization" && (m.fields.some((f) => f.name === "organizationId") || SPECIAL[m.name]))
    .map((m) => m.name);
  let pending = [...models];
  for (let pass = 0; pending.length && pass < models.length + 1; pass++) {
    const blocked: string[] = [];
    for (const m of pending) {
      const where = SPECIAL[m] ? SPECIAL[m](organizationId) : { organizationId };
      try {
        await delegate(db, m).deleteMany({ where });
      } catch (e) {
        if ((e as { code?: string }).code === "P2003" || /foreign key/i.test(String((e as Error).message))) blocked.push(m);
        else throw e;
      }
    }
    if (blocked.length === pending.length) throw new Error(`Cannot delete organization data; blocked by foreign keys: ${blocked.join(", ")}`);
    pending = blocked;
  }
  await db.organization.delete({ where: { id: organizationId } });
}
