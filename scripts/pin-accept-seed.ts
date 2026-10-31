/**
 * Seed synthetic Owner, cashier, and manager rows for a manual till check.
 *
 *   $env:DATABASE_URL = "file:C:/absolute/path/inside/this/worktree/prisma/pin-manual.db"
 *   npx prisma migrate deploy
 *   npx tsx scripts/pin-accept-seed.ts
 *
 * The password is random and is written only to a gitignored
 * `<database>.credentials.json` next to that file. The script prints "seeded".
 * It refuses prisma/pin-accept.db (the E-21 evidence file), dev.db, anything
 * outside this worktree, and non-file database URLs.
 */
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "../src/server/db/client";
import { hashPassword } from "../src/server/auth/password";
import { assertDisposableSqliteTarget } from "./pin-accept-target";

async function main() {
  const dbPath = assertDisposableSqliteTarget(process.env.DATABASE_URL);
  const tag = Date.now().toString(36);
  const password = randomBytes(18).toString("base64url");
  const org = await prisma.organization.create({ data: { name: `PIN accept ${tag}` } });
  const outlet = await prisma.outlet.create({ data: { organizationId: org.id, code: `PA${tag}`.slice(0, 12), name: "Front" } });
  await prisma.kitchenStation.create({ data: { organizationId: org.id, outletId: outlet.id, name: "Kitchen", kind: "KITCHEN" } });

  async function user(name: string, role: string, outletId: string | null) {
    const email = `${name.toLowerCase().replace(/\s+/g, ".")}.${tag}@example.com`;
    const row = await prisma.user.create({ data: { organizationId: org.id, email, name, passwordHash: await hashPassword(password) } });
    await prisma.membership.create({ data: { organizationId: org.id, userId: row.id, outletId, role } });
    return { name, email, role };
  }

  const owner = await user("Omar Owner", "OWNER", null);
  const cashier = await user("Asha Cashier", "CASHIER", outlet.id);
  const manager = await user("Meera Manager", "MANAGER", outlet.id);
  const credentials = path.join(path.dirname(dbPath), `${path.basename(dbPath, ".db")}.credentials.json`);
  writeFileSync(credentials, JSON.stringify({ password, outletName: outlet.name, owner, cashier, manager }, null, 2));
  await prisma.$disconnect();
  console.log("seeded");
}

main().catch(async () => {
  console.error("seed failed");
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
