import { z } from "zod";
import { getSignInTiming, updateSignInTiming } from "@/server/services/signInTimingSettings";
import { addClosures, listClosures, removeClosure } from "@/server/services/operatingCalendar";
import { getSalesTargets, saveSalesTargets } from "@/server/services/salesTargets";
import { prisma } from "@/server/db/client";
import { createRouter, outletQuery } from "@/server/api/router";
import { RATE_POLICIES } from "@/server/api/rateLimit";
import { scanTableQr } from "@/server/qr/scan";
import { getTokenSettings, updateTokenSettings, releaseSettledTokens } from "@/server/services/orderToken";
import {
  createUnit, updateUnit, listUnits, createUnitConversion, createMaterialCategory,
  createMaterial, updateMaterial, listMaterials, getMaterial,
  createVendor, updateVendor, setVendorStatus, listVendors, getVendor, linkVendorMaterial,
  createOutlet, updateOutlet, listOutlets, getOnlineOrderingState, setOnlineOrderingPaused,
  createFloor, createTable, updateTable, setTableStatus, rotateTableQr, revokeTableQr, getOutletCommonQr, rotateOutletCommonQr, revokeOutletCommonQr, listTables, saveFloorPlan,
} from "@/server/services/masterData";
import {
  getOrganization, updateOrganization, listDepartments, createDepartment, updateDepartment,
  listFloors, updateFloor, listUnitConversions, listMaterialCategories,
} from "@/server/services/adminQueries";
import { listIntegrations, upsertIntegration } from "@/server/services/integrations";
import { importMasterData } from "@/server/services/bulkImport";
import { addVendorContact, updateVendorContact, removeVendorContact, listVendorContacts } from "@/server/services/vendorContacts";
import { listOutletCharges, saveOutletCharge } from "@/server/services/orderCharges";

export const runtime = "nodejs";

const bool = z.enum(["true", "false"]).optional().transform((v) => (v === undefined ? undefined : v === "true"));
const pageQ = z.object({ take: z.coerce.number().int().positive().max(200).optional(), cursor: z.string().optional(), search: z.string().max(100).optional(), active: bool, status: z.string().max(20).optional() });

export const { GET, POST, PATCH, DELETE } = createRouter([
  // organization
  { method: "GET", path: "organization", access: "signed-in", /* organization name, timezone and currency for the caller's own organization; editing needs org.manage */ handler: ({ ctx }) => getOrganization(prisma, ctx) },
  { method: "PATCH", path: "organization", permission: "org.manage", reauth: "settings.manage", handler: ({ ctx, body }) => updateOrganization(ctx, body as never) },
  // Owner's sign-in timing: idle sign-out and counter auto-lock (services/signInTimingSettings.ts).
  { method: "GET", path: "organization/sign-in-timing", permission: "org.manage", handler: ({ ctx }) => getSignInTiming(prisma, ctx) },
  { method: "PATCH", path: "organization/sign-in-timing", permission: "org.manage", reauth: "settings.manage", handler: ({ ctx, body }) => updateSignInTiming(ctx, body) },
  // Operating calendar (Owner Dashboard Slice 1B): planned closures per outlet (services/operatingCalendar.ts).
  { method: "GET", path: "closures", permission: ["outlet.manage", "dashboard.owner"], handler: ({ ctx, query }) => listClosures(prisma, ctx, query) },
  { method: "POST", path: "closures", permission: "outlet.manage", handler: ({ ctx, body }) => addClosures(ctx, body) },
  { method: "DELETE", path: "closures/:id", permission: "outlet.manage", handler: ({ ctx, params }) => removeClosure(ctx, params.id) },
  // Daily sales targets (Owner Dashboard Slice 1C): the owner's figures (services/salesTargets.ts).
  { method: "GET", path: "sales-targets", permission: "dashboard.owner", handler: ({ ctx, query }) => getSalesTargets(prisma, ctx, query) },
  { method: "PATCH", path: "sales-targets", permission: "dashboard.owner", handler: ({ ctx, body }) => saveSalesTargets(ctx, body) },
  // departments (outlet-level)
  { method: "GET", path: "departments", permission: ["inventory.view", "master.view"], handler: ({ ctx, query }) => listDepartments(prisma, ctx, outletQuery.parse(query).outletId) },
  { method: "POST", path: "departments", permission: "outlet.manage", handler: ({ ctx, body }) => createDepartment(ctx, body as never) },
  { method: "PATCH", path: "departments/:id", permission: "outlet.manage", handler: ({ ctx, params, body }) => updateDepartment(ctx, params.id, body as never) },
  // units
  { method: "GET", path: "unit-conversions", permission: "master.view", handler: ({ ctx }) => listUnitConversions(prisma, ctx) },
  { method: "GET", path: "material-categories", permission: "master.view", handler: ({ ctx }) => listMaterialCategories(prisma, ctx) },
  { method: "GET", path: "units", permission: "master.view", handler: ({ ctx }) => listUnits(prisma, ctx) },
  { method: "POST", path: "units", permission: "master.manage", handler: ({ ctx, body }) => createUnit(ctx, body as never) },
  { method: "PATCH", path: "units/:id", permission: "master.manage", handler: ({ ctx, params, body }) => updateUnit(ctx, params.id, body as never) },
  { method: "POST", path: "unit-conversions", permission: "master.manage", handler: ({ ctx, body }) => createUnitConversion(ctx, body as never) },
  // materials
  { method: "POST", path: "material-categories", permission: "master.manage", handler: ({ ctx, body }) => createMaterialCategory(ctx, body as never) },
  { method: "GET", path: "materials", permission: "master.view", handler: ({ ctx, query }) => listMaterials(prisma, ctx, pageQ.extend({ categoryId: z.string().optional() }).parse(query)) },
  { method: "POST", path: "materials", permission: "master.manage", handler: ({ ctx, body }) => createMaterial(ctx, body as never) },
  { method: "GET", path: "materials/:id", permission: "master.view", handler: ({ ctx, params }) => getMaterial(prisma, ctx, params.id) },
  { method: "PATCH", path: "materials/:id", permission: "master.manage", handler: ({ ctx, params, body }) => updateMaterial(ctx, params.id, body as never) },
  // vendors
  // bulk import from a CSV (audit MD-21): a dry run by default; `commit: true` writes, all or nothing
  { method: "POST", path: "import/:kind", permission: ["master.manage", "vendor.manage"], rateLimit: RATE_POLICIES.importPerUser, handler: ({ ctx, params, body }) => importMasterData(ctx, z.enum(["materials", "vendors"]).parse(params.kind), body as never) },
  // vendor contacts: several people to call per vendor (audit MD-15)
  { method: "GET", path: "vendors/:id/contacts", permission: "vendor.view", handler: ({ ctx, params }) => listVendorContacts(prisma, ctx, params.id) },
  { method: "POST", path: "vendors/:id/contacts", permission: "vendor.manage", handler: ({ ctx, params, body }) => addVendorContact(ctx, params.id, body as never) },
  { method: "PATCH", path: "vendor-contacts/:contactId", permission: "vendor.manage", handler: ({ ctx, params, body }) => updateVendorContact(ctx, params.contactId, body as never) },
  { method: "DELETE", path: "vendor-contacts/:contactId", permission: "vendor.manage", handler: ({ ctx, params }) => removeVendorContact(ctx, params.contactId) },
  { method: "GET", path: "vendors", permission: "vendor.view", handler: ({ ctx, query }) => listVendors(prisma, ctx, pageQ.parse(query)) },
  { method: "POST", path: "vendors", permission: "vendor.manage", handler: ({ ctx, body }) => createVendor(ctx, body as never) },
  { method: "GET", path: "vendors/:id", permission: "vendor.view", handler: ({ ctx, params }) => getVendor(prisma, ctx, params.id) },
  { method: "PATCH", path: "vendors/:id", permission: "vendor.manage", handler: ({ ctx, params, body }) => updateVendor(ctx, params.id, body as never) },
  { method: "POST", path: "vendors/:id/status", permission: "vendor.manage", handler: ({ ctx, params, body }) => setVendorStatus(ctx, params.id, body as never) },
  { method: "POST", path: "vendors/:id/materials", permission: "vendor.manage", handler: ({ ctx, params, body }) => linkVendorMaterial(ctx, { ...(body as object), vendorId: params.id } as never) },
  // outlets
  { method: "GET", path: "outlets", access: "signed-in", /* lists only the outlets the caller is assigned to (all outlets for organization-wide roles) */ handler: ({ ctx }) => listOutlets(prisma, ctx) },
  { method: "POST", path: "outlets", permission: "org.manage", reauth: "settings.manage", handler: ({ ctx, body }) => createOutlet(ctx, body as never) },
  // One-tap pause of guest ordering and table requests (no password: reversible, for a rush or an outage).
  { method: "GET", path: "outlets/:id/online-pause", permission: "outlet.manage", handler: ({ ctx, params }) => getOnlineOrderingState(prisma, ctx, params.id) },
  { method: "POST", path: "outlets/:id/online-pause", permission: "outlet.manage", handler: ({ ctx, params, body }) => setOnlineOrderingPaused(ctx, params.id, z.object({ paused: z.boolean() }).strict().parse(body).paused) },
  { method: "PATCH", path: "outlets/:id", permission: "outlet.manage", reauth: "settings.manage", handler: ({ ctx, params, body }) => updateOutlet(ctx, params.id, body as never) },
  // Customer token numbering (daily / cyclic range), held tokens and their release (services/orderToken.ts).
  // Service / packaging / delivery charges (services/orderCharges.ts): the till reads them to offer the charges that
  // apply; only the Owner or an Admin sets them (they change every bill and invoice).
  { method: "GET", path: "outlets/:id/charges", permission: ["outlet.manage", "order.create", "order.modify"], handler: ({ ctx, params }) => listOutletCharges(prisma, ctx, params.id) },
  { method: "POST", path: "outlets/:id/charges", permission: "outlet.structure", reauth: "settings.manage", handler: ({ ctx, params, body }) => saveOutletCharge(ctx, params.id, body as never) },
  { method: "GET", path: "outlets/:id/tokens", permission: "outlet.manage", handler: ({ ctx, params }) => getTokenSettings(prisma, ctx, params.id) },
  { method: "PATCH", path: "outlets/:id/tokens", permission: "outlet.manage", handler: ({ ctx, params, body }) => updateTokenSettings(ctx, params.id, body as never) },
  { method: "POST", path: "outlets/:id/tokens/release-settled", permission: "outlet.manage", handler: ({ ctx, params }) => releaseSettledTokens(ctx, params.id) },
  // integration connections (webhook tenant binding; secrets are write-only)
  { method: "GET", path: "integrations", permission: "integration.manage", handler: ({ ctx }) => listIntegrations(prisma, ctx) },
  { method: "POST", path: "integrations", permission: "integration.manage", reauth: "settings.manage", handler: ({ ctx, body }) => upsertIntegration(ctx, body as never) },
  // floors + tables
  { method: "GET", path: "floors", permission: "master.view", handler: ({ ctx, query }) => listFloors(prisma, ctx, outletQuery.parse(query).outletId) },
  { method: "PATCH", path: "floors/:id", permission: "outlet.manage", handler: ({ ctx, params, body }) => updateFloor(ctx, params.id, body as never) },
  { method: "POST", path: "floors", permission: "outlet.manage", handler: ({ ctx, body }) => createFloor(ctx, body as never) },
  { method: "GET", path: "tables", permission: ["order.view", "reservation.manage", "outlet.manage"], handler: ({ ctx, query }) => listTables(prisma, ctx, outletQuery.parse(query).outletId) },
  { method: "POST", path: "tables", permission: "outlet.manage", handler: ({ ctx, body }) => createTable(ctx, body as never) },
  // Floor plan (roadmap G-26): save where one floor's tables stand.
  { method: "POST", path: "tables/layout", permission: "outlet.manage", handler: ({ ctx, body }) => saveFloorPlan(ctx, body as never) },
  { method: "PATCH", path: "tables/:id", permission: "outlet.manage", handler: ({ ctx, params, body }) => updateTable(ctx, params.id, body as never) },
  { method: "POST", path: "tables/:id/status", permission: ["outlet.manage", "order.modify"], handler: ({ ctx, params, body }) => setTableStatus(ctx, params.id, z.object({ status: z.string() }).parse(body).status) },
  { method: "POST", path: "tables/:id/qr", permission: "outlet.manage", feature: "guestQr", handler: ({ ctx, params }) => rotateTableQr(ctx, params.id) },
  { method: "POST", path: "tables/:id/qr/revoke", permission: "outlet.manage", feature: "guestQr", handler: ({ ctx, params }) => revokeTableQr(ctx, params.id) },
  // The restaurant's common QR (one code for every table; docs/common-qr-ordering.md).
  { method: "GET", path: "outlets/:id/common-qr", permission: "outlet.manage", feature: "guestQr", handler: ({ ctx, params }) => getOutletCommonQr(ctx, params.id) },
  { method: "POST", path: "outlets/:id/common-qr", permission: "outlet.manage", feature: "guestQr", handler: ({ ctx, params }) => rotateOutletCommonQr(ctx, params.id) },
  { method: "POST", path: "outlets/:id/common-qr/revoke", permission: "outlet.manage", feature: "guestQr", handler: ({ ctx, params }) => revokeOutletCommonQr(ctx, params.id) },
  // staff QR scanner: read-only check of what a scanned table QR opens (POST so the token never sits in a URL or access log)
  { method: "POST", path: "table-qr/scan", permission: ["outlet.manage", "order.view", "reservation.manage"], feature: "guestQr", rateLimit: RATE_POLICIES.qrScanPerUser, handler: ({ ctx, body, req }) => scanTableQr(ctx, body, { requestOrigin: req.nextUrl.origin }) },
]);
