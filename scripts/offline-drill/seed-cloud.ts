/**
 * Offline-billing drill (scripts/offline-drill/drill.ts): seeds the stand-in "cloud" database (DATABASE_URL = a scratch
 * file) with one restaurant: an Owner, a manager (Asha; managers can cancel, cashiers cannot, offline as online), one dish, and a counter (print station) with offline billing on
 * under the series CT1. Prints one JSON line with the ids and the counter's token.
 */
import { prisma } from "@/server/db/client";
import { buildAccessContext } from "@/server/auth/context";
import { createMenuItem } from "@/server/services/menu";
import { createPrintStation, setStationOffline } from "@/server/services/printStations";

async function main() {
  const org = await prisma.organization.create({ data: { name: "Drill Cafe", timezone: "Asia/Kolkata" } });
  const outlet = await prisma.outlet.create({ data: { organizationId: org.id, code: "DRL1", name: "Drill Cafe Main", timezone: "Asia/Kolkata", invoiceSeries: "DR" } });
  const owner = await prisma.user.create({ data: { organizationId: org.id, email: "owner@drill.local", name: "Owner", passwordHash: "x" } });
  await prisma.membership.create({ data: { organizationId: org.id, userId: owner.id, outletId: null, role: "OWNER" } });
  const asha = await prisma.user.create({ data: { organizationId: org.id, email: "asha@drill.local", name: "Asha", passwordHash: "x" } });
  await prisma.membership.create({ data: { organizationId: org.id, userId: asha.id, outletId: outlet.id, role: "MANAGER" } });
  const ownerCtx = await buildAccessContext(prisma, owner.id);
  const tea = await createMenuItem(ownerCtx, { name: "Tea", price: 40, taxPct: 5 } as never);
  const st = await createPrintStation(ownerCtx, { outletId: outlet.id, name: "Till 1" });
  await setStationOffline(ownerCtx, st.station.id, { enabled: true, series: "CT1" });
  console.log("SEED " + JSON.stringify({ orgId: org.id, outletId: outlet.id, ownerId: owner.id, ashaId: asha.id, teaId: tea.id, stationId: st.station.id, token: st.token }));
  await prisma.$disconnect();
  process.exit(0); // a service timer must not keep this helper alive
}
main().catch((e) => { console.error(e); process.exit(1); });
