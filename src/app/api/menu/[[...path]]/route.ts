import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter } from "@/server/api/router";
import {
  listMenu, listMenuCategories, createMenuCategory, updateMenuCategory, createMenuItem, updateMenuItem, setMenuItemAvailability,
  addVariant, updateVariant, createModifierGroup, updateModifierGroup, addModifierOption, updateModifierOption, attachModifierGroup, detachModifierGroup, setOutletMenuItem,
} from "@/server/services/menu";
import { listModifierGroups } from "@/server/services/adminQueries";
import { importCodersCafeData, previewCodersCafeImport } from "@/server/services/codersCafeData";
import { popularDishes, upsellSuggestions } from "@/server/services/upsell";
import { currentEdition } from "@/server/config/edition";
import { NotFoundError } from "@/server/db/scope";

export const runtime = "nodejs";

const menuQuery = z.object({ activeOnly: z.enum(["true", "false"]).optional().transform((v) => v === "true"), categoryId: z.string().optional(), outletId: z.string().optional() });
const outletOnly = z.object({ outletId: z.string().min(1).max(64) });
/**
 * The Coders' Cafe data is one restaurant's own data (recipes, suppliers, purchase prices): only RESTORA Desktop, the
 * café's installation, offers it. On the hosted edition the endpoint does not exist (as deferred features answer).
 */
const desktopOnly = () => {
  if (currentEdition() !== "desktop") throw new NotFoundError("Unknown endpoint");
};

export const { GET, POST, PATCH, DELETE } = createRouter([
  { method: "GET", path: "", permission: "menu.view", handler: ({ ctx, query }) => listMenu(prisma, ctx, menuQuery.parse(query)) },
  // Hints for the person taking the order: dishes guests pair with what is on it, and the ones worth recommending (reason in words, no margins).
  { method: "GET", path: "upsell", permission: "order.create", handler: ({ ctx, query }) => {
    const q = z.object({ outletId: z.string().min(1), items: z.string().max(2000).optional(), limit: z.coerce.number().int().min(1).max(5).optional() }).parse(query);
    return upsellSuggestions(prisma, ctx, { outletId: q.outletId, menuItemIds: (q.items ?? "").split(",").filter(Boolean), limit: q.limit });
  } },
  // The outlet's most-sold dishes for the POS "Popular" tab (ids only, no figures).
  { method: "GET", path: "popular", permission: "order.create", handler: ({ ctx, query }) => popularDishes(prisma, ctx, z.object({ outletId: z.string().min(1) }).parse(query)) },
  { method: "GET", path: "categories", permission: "menu.view", handler: ({ ctx }) => listMenuCategories(prisma, ctx) },
  { method: "POST", path: "categories", permission: "menu.manage", handler: ({ ctx, body }) => createMenuCategory(ctx, body as never) },
  { method: "PATCH", path: "categories/:id", permission: "menu.manage", handler: ({ ctx, params, body }) => updateMenuCategory(ctx, params.id, body as never) },
  { method: "POST", path: "items", permission: "menu.manage", handler: ({ ctx, body }) => createMenuItem(ctx, body as never) },
  { method: "PATCH", path: "items/:id", permission: "menu.manage", handler: ({ ctx, params, body }) => updateMenuItem(ctx, params.id, body as never) },
  { method: "POST", path: "items/:id/availability", permission: "menu.manage", handler: ({ ctx, params, body }) => setMenuItemAvailability(ctx, params.id, body as never) },
  { method: "POST", path: "items/:id/variants", permission: "menu.manage", handler: ({ ctx, params, body }) => addVariant(ctx, { ...(body as object), menuItemId: params.id } as never) },
  { method: "PATCH", path: "variants/:id", permission: "menu.manage", handler: ({ ctx, params, body }) => updateVariant(ctx, params.id, body as never) },
  { method: "GET", path: "modifier-groups", permission: "menu.view", handler: ({ ctx }) => listModifierGroups(prisma, ctx) },
  { method: "POST", path: "modifier-groups", permission: "menu.manage", handler: ({ ctx, body }) => createModifierGroup(ctx, body as never) },
  { method: "PATCH", path: "modifier-groups/:id", permission: "menu.manage", handler: ({ ctx, params, body }) => updateModifierGroup(ctx, params.id, body as never) },
  { method: "POST", path: "modifier-groups/:id/options", permission: "menu.manage", handler: ({ ctx, params, body }) => addModifierOption(ctx, { ...(body as object), groupId: params.id } as never) },
  { method: "PATCH", path: "modifier-options/:id", permission: "menu.manage", handler: ({ ctx, params, body }) => updateModifierOption(ctx, params.id, body as never) },
  { method: "POST", path: "items/:id/modifier-groups/:groupId", permission: "menu.manage", handler: ({ ctx, params }) => attachModifierGroup(ctx, params.id, params.groupId) },
  { method: "DELETE", path: "items/:id/modifier-groups/:groupId", permission: "menu.manage", handler: ({ ctx, params }) => detachModifierGroup(ctx, params.id, params.groupId) },
  // The owner's reviewed Coders' Cafe data — menu, recipes (drafts stay drafts), materials and packaging, suppliers
  // (pending), opening stock, tables T01–T10 — into an EMPTY menu, all or nothing, never changing an existing record
  // (services/codersCafeData.ts, the same import as the desktop first run). GET: the report without writing.
  { method: "GET", path: "starter", permission: "menu.manage", handler: async ({ ctx, query }) => { desktopOnly(); return previewCodersCafeImport(ctx, { outletId: outletOnly.parse(query).outletId }, prisma); } },
  { method: "POST", path: "starter", permission: "menu.manage", handler: async ({ ctx, body }) => { desktopOnly(); return importCodersCafeData(ctx, { outletId: outletOnly.parse(body).outletId }, prisma); } },
  // Per-outlet overrides (menu.manage at that outlet)
  { method: "POST", path: "outlets/:outletId/items/:id", permission: ["menu.price_override", "menu.availability"], handler: ({ ctx, params, body }) => setOutletMenuItem(ctx, { ...(body as object), outletId: params.outletId, menuItemId: params.id } as never) },
]);
