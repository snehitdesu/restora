import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter } from "@/server/api/router";
import { assertOutletAccess, ForbiddenError } from "@/server/db/scope";
import { canSeeStockValue } from "@/server/services/costVisibility";
import type { AccessContext } from "@/server/db/scope";

/** Plate costs are costs: a kitchen login reads recipes, not what they cost (proposal pp. 8, 12). */
function assertMaySeeCost(ctx: AccessContext, outletId: string) {
  if (!canSeeStockValue(ctx, outletId)) throw new ForbiddenError("Your role does not include cost figures");
}
import {
  listRecipes, getRecipe, createRecipe, createRecipeVersion, updateRecipeVersion, addRecipeLine, removeRecipeLine,
  approveRecipeVersion, archiveRecipeVersion, calculateRecipeCost, menuItemCostAndMargin, describeCostLines, describeRecipeCost, setRecipeStocked,
} from "@/server/services/recipe";

export const runtime = "nodejs";

const costQuery = z.object({ outletId: z.string().min(1), quantity: z.coerce.number().positive().optional() });
const listQuery = z.object({ outputType: z.string().optional(), search: z.string().trim().max(100).optional(), take: z.coerce.number().int().positive().max(500).optional(), cursor: z.string().optional() });

export const { GET, POST, PATCH, DELETE } = createRouter([
  { method: "GET", path: "", permission: "recipe.view", handler: ({ ctx, query }) => listRecipes(prisma, ctx, listQuery.parse(query)) },
  { method: "POST", path: "", permission: "recipe.manage", handler: ({ ctx, body }) => createRecipe(ctx, body as never) },
  { method: "GET", path: ":id", permission: "recipe.view", handler: ({ ctx, params }) => getRecipe(prisma, ctx, params.id) },
  { method: "POST", path: ":id/stocked", permission: "recipe.approve", handler: ({ ctx, params, body }) => setRecipeStocked(ctx, params.id, z.object({ stocked: z.boolean() }).parse(body).stocked) },
  { method: "POST", path: ":id/versions", permission: "recipe.manage", handler: ({ ctx, params, body }) => createRecipeVersion(ctx, params.id, body as never) },
  { method: "PATCH", path: "versions/:id", permission: "recipe.manage", handler: ({ ctx, params, body }) => updateRecipeVersion(ctx, params.id, body as never) },
  { method: "POST", path: "versions/:id/lines", permission: "recipe.manage", handler: ({ ctx, params, body }) => addRecipeLine(ctx, params.id, body as never) },
  { method: "DELETE", path: "lines/:id", permission: "recipe.manage", handler: ({ ctx, params }) => removeRecipeLine(ctx, params.id) },
  { method: "POST", path: "versions/:id/approve", permission: "recipe.approve", handler: ({ ctx, params }) => approveRecipeVersion(ctx, params.id) },
  { method: "POST", path: "versions/:id/archive", permission: "recipe.manage", handler: ({ ctx, params }) => archiveRecipeVersion(ctx, params.id) },
  {
    method: "GET", path: "versions/:id/cost", permission: ["reports.view", "purchase.view", "finance.view"],
    handler: async ({ ctx, params, query }) => {
      const q = costQuery.parse(query);
      assertOutletAccess(ctx, q.outletId);
      assertMaySeeCost(ctx, q.outletId);
      const c = await calculateRecipeCost(prisma, ctx, params.id, q);
      return describeRecipeCost(prisma, ctx, c);
    },
  },
  {
    method: "GET", path: "menu-items/:id/margin", permission: ["reports.view", "purchase.view", "finance.view"],
    handler: async ({ ctx, params, query }) => {
      const outletId = costQuery.parse(query).outletId;
      assertOutletAccess(ctx, outletId);
      assertMaySeeCost(ctx, outletId);
      const m = await menuItemCostAndMargin(prisma, ctx, params.id, outletId);
      return { ...m, lines: await describeCostLines(prisma, ctx, m.lines) };
    },
  },
]);
