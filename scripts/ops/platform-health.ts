/**
 * Operator command: every restaurant's health score (last 14 days) and what they use most.
 *
 *   DATABASE_URL   the database (written to a local file by the host's tooling; never printed)
 *   npx tsx scripts/ops/platform-health.ts          table on screen
 *   npx tsx scripts/ops/platform-health.ts --json   the same as JSON
 *
 * Read-only. Counts only: no guest or staff names, no amounts.
 */
import { PrismaClient } from "@prisma/client";
import { directDatabaseUrl } from "../hosted-migrate.mjs";
import { platformHealth } from "@/server/ops/platformHealth";

async function main() {
  const url = process.env.DATABASE_URL ? directDatabaseUrl(process.env) : undefined;
  const db = new PrismaClient(url ? { datasources: { db: { url } } } : undefined);
  try {
    const rows = await platformHealth(db);
    if (process.argv.includes("--json")) {
      console.log(JSON.stringify(rows, null, 2));
      return;
    }
    for (const r of rows) {
      console.log(`${String(r.score).padStart(3)}  ${r.label.padEnd(8)} ${r.name}`);
      console.log(`     billed ${r.openDays}/14 days · signed in ${r.signInDays}/14 days · ${r.paidOrders} paid, ${r.cancelledOrders} cancelled · last order ${r.daysSinceLastOrder ?? "never"} days ago · first order ${r.hoursToFirstOrder ?? "-"} h after sign-up`);
      if (r.reasons.length) console.log(`     ${r.reasons.join("; ")}`);
      if (r.topFeatures.length) console.log(`     most used: ${r.topFeatures.map((f) => `${f.feature} (${f.count})`).join(", ")}`);
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : "failed");
  process.exitCode = 1;
});
