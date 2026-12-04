/**
 * rc.10 offline billing, slice 4 (docs/rc10-offline-billing-plan.md §3.2): what a counter keeps so it can bill while
 * the internet is down, read from the cloud for ONE outlet with that counter's print-station token.
 *
 * Only what billing needs: the organization and outlet, the menu (items, variants, modifiers, categories, outlet
 * overrides), charges, tables, printers, receipt layout, kitchen stations, departments, business-day rules, role
 * overrides, and the outlet's staff with their roles there. Never: password hashes, recovery keys, PINs, two-step
 * secrets, staff e-mails or phones, the guest-QR token, customers, orders, reports or any other outlet.
 *
 * The counter's engine imports it into its own offline database (services/offlineEngine.ts) by row id, filtered to the
 * columns its own schema knows, so a counter one version behind still imports what it understands.
 */
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { ConflictError } from "@/server/db/scope";
import { fiscalYearOf } from "@/domain/gst";
import type { CounterScope } from "@/server/services/offlineOrders";

/** Tables in import order (a row's parents come before it). */
export const SNAPSHOT_TABLES = [
  "organization", "outlet", "outletDayRule", "user", "membership", "rolePermissionOverride", "department", "kitchenStation",
  "menuCategory", "menuItem", "menuItemVariant", "modifierGroup", "modifierOption", "menuItemModifierGroup", "outletMenuItem",
  "floor", "restaurantTable", "outletCharge", "printer", "receiptTemplateVersion", "receiptTemplate",
] as const;
export type SnapshotTable = (typeof SNAPSHOT_TABLES)[number];
type Row = Record<string, unknown>;

export type OfflineSnapshot = {
  version: 1;
  takenAt: string;
  counter: { stationId: string; name: string; series: string; outletId: string; organizationId: string };
  /** The counter series' last number in the current financial year (the engine never goes below it). */
  invoice: { fiscalYear: string; lastNumber: number };
  tables: Record<SnapshotTable, Row[]>;
};

/** Stands in for a password hash on the counter: no password can ever match it. */
export const OFFLINE_NO_PASSWORD = "!offline-counter-no-password";

export async function buildOfflineSnapshot(counter: CounterScope, db: PrismaClient = prisma, now: Date = new Date()): Promise<OfflineSnapshot> {
  if (counter.revokedAt) throw new ConflictError(`Counter "${counter.name}" was revoked`);
  const st = await db.printStation.findFirst({ where: { id: counter.stationId }, select: { offlineEnabledAt: true, offlineSeries: true } });
  if (!st?.offlineEnabledAt || !st.offlineSeries) throw new ConflictError(`Offline billing is off for counter "${counter.name}"; the Owner turns it on under Print stations`);
  const org = counter.organizationId;
  const outletId = counter.outletId;
  const outletWhere = { organizationId: org, outletId };

  const outlet = await db.outlet.findFirstOrThrow({ where: { id: outletId, organizationId: org } });
  // tenant-scope: every query below is limited to this organization, and outlet-level tables to this outlet.
  const memberships = await db.membership.findMany({ where: { organizationId: org, active: true, OR: [{ outletId }, { outletId: null }] } });
  const userIds = [...new Set(memberships.map((m) => m.userId))];
  const users = await db.user.findMany({ where: { organizationId: org, id: { in: userIds }, active: true } });
  const items = await db.menuItem.findMany({ where: { organizationId: org } });
  const itemIds = items.map((i) => i.id);
  const floors = await db.floor.findMany({ where: outletWhere });

  const tables: Record<SnapshotTable, Row[]> = {
    organization: [await db.organization.findUniqueOrThrow({ where: { id: org } })],
    outlet: [{ ...outlet, guestQrToken: null }],
    outletDayRule: await db.outletDayRule.findMany({ where: outletWhere }),
    user: users.map((u) => ({ ...u, email: `${u.id}@offline.counter`, phone: null, passwordHash: OFFLINE_NO_PASSWORD, recoveryKeyHash: null, recoveryKeyCreatedAt: null, isSuperAdmin: false })),
    membership: memberships.filter((m) => users.some((u) => u.id === m.userId)),
    rolePermissionOverride: await db.rolePermissionOverride.findMany({ where: { organizationId: org } }),
    department: await db.department.findMany({ where: outletWhere }),
    kitchenStation: await db.kitchenStation.findMany({ where: outletWhere }),
    menuCategory: await db.menuCategory.findMany({ where: { organizationId: org } }),
    menuItem: items,
    menuItemVariant: await db.menuItemVariant.findMany({ where: { organizationId: org } }),
    modifierGroup: await db.modifierGroup.findMany({ where: { organizationId: org } }),
    modifierOption: await db.modifierOption.findMany({ where: { organizationId: org } }),
    menuItemModifierGroup: await db.menuItemModifierGroup.findMany({ where: { menuItemId: { in: itemIds } } }),
    outletMenuItem: await db.outletMenuItem.findMany({ where: outletWhere }),
    floor: floors,
    restaurantTable: await db.restaurantTable.findMany({ where: outletWhere }),
    outletCharge: await db.outletCharge.findMany({ where: outletWhere }),
    printer: await db.printer.findMany({ where: outletWhere }),
    receiptTemplateVersion: await db.receiptTemplateVersion.findMany({ where: { organizationId: org } }),
    receiptTemplate: await db.receiptTemplate.findMany({ where: outletWhere }),
  };

  const fiscalYear = fiscalYearOf(new Intl.DateTimeFormat("en-CA", { timeZone: outlet.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now));
  const seq = await db.invoiceSequence.findUnique({ where: { outletId_fiscalYear_kind: { outletId, fiscalYear, kind: `INVOICE:${st.offlineSeries}` } } });

  return {
    version: 1,
    takenAt: now.toISOString(),
    counter: { stationId: counter.stationId, name: counter.name, series: st.offlineSeries, outletId, organizationId: org },
    invoice: { fiscalYear, lastNumber: seq?.lastNumber ?? 0 },
    tables: JSON.parse(JSON.stringify(tables)) as Record<SnapshotTable, Row[]>,
  };
}
