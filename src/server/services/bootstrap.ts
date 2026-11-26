/**
 * First-run provisioning: creates the organization, its first outlet and the
 * OWNER account in one transaction. Production-safe and unrelated to the demo
 * seed: it never deletes anything and refuses to run once ANY organization or
 * user exists, so it can only ever initialize an empty database.
 *
 * Invoked by `npm run bootstrap:owner` (scripts/bootstrap-owner.ts); there is
 * deliberately no HTTP endpoint for it.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { PASSWORD_MAX_BYTES } from "@/constants/password";
import { isValidTimeZone } from "@/domain/time";
import { hashPassword } from "@/server/auth/password";
import { assertPasswordPolicy } from "@/server/auth/account";
import { ConflictError } from "@/server/db/scope";
import { runInTx } from "@/server/services/_workflow";

export const bootstrapSchema = z.object({
  organizationName: z.string().trim().min(1).max(120),
  outletName: z.string().trim().min(1).max(120),
  outletCode: z.string().trim().regex(/^[A-Z0-9][A-Z0-9_-]{0,19}$/, "Outlet code: 1-20 of A-Z, 0-9, _ or -, starting with a letter or digit"),
  timezone: z.string().trim().refine(isValidTimeZone, "Unknown IANA timezone").default("Asia/Kolkata"),
  currency: z.string().trim().regex(/^[A-Z]{3}$/, "Currency must be a 3-letter ISO code").default("INR"),
  ownerName: z.string().trim().min(1).max(120),
  ownerEmail: z.string().trim().email().max(200),
  ownerPassword: z.string().max(PASSWORD_MAX_BYTES * 4),
});
export type BootstrapInput = z.input<typeof bootstrapSchema>;

export const ALREADY_INITIALIZED = "Database is already initialized (an organization or user exists); bootstrap refuses to run";

async function assertEmpty(db: Pick<PrismaClient, "organization" | "user">) {
  const [orgs, users] = await Promise.all([db.organization.count(), db.user.count()]);
  if (orgs > 0 || users > 0) throw new ConflictError(ALREADY_INITIALIZED);
}

export async function bootstrapOwner(db: PrismaClient, input: BootstrapInput) {
  const data = bootstrapSchema.parse(input);
  const email = data.ownerEmail.toLowerCase();
  assertPasswordPolicy(data.ownerPassword, { email, name: data.ownerName });
  await assertEmpty(db); // fail fast before the (slow) hash
  const passwordHash = await hashPassword(data.ownerPassword);
  return runInTx(db, async (tx) => {
    await assertEmpty(tx); // authoritative re-check inside the serializable transaction
    const org = await tx.organization.create({ data: { name: data.organizationName, currency: data.currency, timezone: data.timezone } });
    const outlet = await tx.outlet.create({ data: { organizationId: org.id, code: data.outletCode, name: data.outletName, currency: data.currency, timezone: data.timezone } });
    const owner = await tx.user.create({ data: { organizationId: org.id, email, name: data.ownerName, passwordHash, active: true } });
    await tx.membership.create({ data: { organizationId: org.id, userId: owner.id, outletId: null, role: "OWNER" } });
    await tx.auditLog.create({
      data: {
        organizationId: org.id, actorId: null, action: "BOOTSTRAP", entityType: "Organization", entityId: org.id,
        after: JSON.stringify({ outletId: outlet.id, outletCode: outlet.code, ownerId: owner.id, ownerEmail: email }),
      },
    });
    return { organizationId: org.id, outletId: outlet.id, ownerId: owner.id, ownerEmail: email };
  });
}
export const OWNER_EMAIL_IN_USE = "An account already exists for this email address";
export const ORGANIZATION_NAME_IN_USE = "An organization with this exact name already exists; provisioning refuses to create a second one";
export const NOT_INITIALIZED = "The database has no organization yet: create the first workspace with bootstrap:owner, not provisioning";

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/**
 * Operator-only provisioning of an ADDITIONAL restaurant workspace on an initialized hosted database: a new
 * organization, its first outlet and its OWNER (organization-wide membership), in one transaction, with an
 * OWNER_PROVISION audit row. Invoked only by scripts/provision-owner.ts; there is deliberately no HTTP endpoint, and it
 * does not depend on (or open) public sign-up.
 *
 * Tenant isolation: everything it creates belongs to the new organization; it never reads or changes another
 * organization's rows. The only cross-tenant reads are existence checks (marked tenant-scope below): the owner email is
 * unique across RESTORA, and an organization name already in use is refused so a repeated run cannot create a duplicate
 * restaurant. Refuses on an empty database (the first workspace is bootstrap:owner's), a weak password (RESTORA's
 * policy, checked before hashing), an email already in use (also the unique index, inside the transaction) and an
 * exact organization name already in use.
 */
async function assertCanProvision(db: Pick<PrismaClient, "organization" | "user">, data: { organizationName: string }, email: string) {
  // tenant-scope: existence-only checks across tenants before the new tenant exists (counts / ids, no tenant data read)
  if ((await db.organization.count()) === 0) throw new ConflictError(NOT_INITIALIZED);
  // tenant-scope: global email uniqueness before the new tenant exists (the unique index is the final guard)
  if (await db.user.findUnique({ where: { email }, select: { id: true } })) throw new ConflictError(OWNER_EMAIL_IN_USE);
  // tenant-scope: refuse an exact organization name already in use (existence only), so a repeated run cannot duplicate a restaurant
  if (await db.organization.findFirst({ where: { name: data.organizationName }, select: { id: true } })) throw new ConflictError(ORGANIZATION_NAME_IN_USE);
}

export async function provisionOwner(db: PrismaClient, input: BootstrapInput) {
  const data = bootstrapSchema.parse(input);
  const email = data.ownerEmail.toLowerCase();
  assertPasswordPolicy(data.ownerPassword, { email, name: data.ownerName });
  await assertCanProvision(db, data, email); // fail fast before the (slow) hash

  const passwordHash = await hashPassword(data.ownerPassword);
  try {
    return await runInTx(db, async (tx) => {
      await assertCanProvision(tx, data, email); // authoritative re-check inside the serializable transaction
      const org = await tx.organization.create({ data: { name: data.organizationName, currency: data.currency, timezone: data.timezone } });
      const outlet = await tx.outlet.create({ data: { organizationId: org.id, code: data.outletCode, name: data.outletName, currency: data.currency, timezone: data.timezone } });
      const owner = await tx.user.create({ data: { organizationId: org.id, email, name: data.ownerName, passwordHash, active: true } });
      await tx.membership.create({ data: { organizationId: org.id, userId: owner.id, outletId: null, role: "OWNER" } });
      await tx.auditLog.create({
        data: {
          organizationId: org.id, actorId: null, action: "OWNER_PROVISION", entityType: "Organization", entityId: org.id,
          after: JSON.stringify({ outletId: outlet.id, outletCode: outlet.code, ownerId: owner.id, ownerEmail: email, source: "operator_cli" }),
        },
      });
      return { organizationId: org.id, outletId: outlet.id, ownerId: owner.id, ownerEmail: email };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError(OWNER_EMAIL_IN_USE);
    throw error;
  }
}
