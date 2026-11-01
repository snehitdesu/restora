/**
 * Setup: opening stock
 *
 * POST /api/setup/opening-stock/validate  { items }            format check only (no database access)
 * POST /api/setup/opening-stock           { outletId, items }  all-or-nothing import to the inventory ledger
 *
 * Served by the shared router: session authentication, same-origin check,
 * body size / JSON bounds, outletId-in-organization check and error mapping
 * (ValidationError 422 with per-row `details.errors`, Forbidden 403, NotFound
 * 404). The service enforces `inventory.adjust` at the outlet.
 *
 * Responses are plain JSON (not the router's `{ ok, data }` envelope) because
 * the setup screen reads `summary` / `importedCount` / `totalValue` directly.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { createRouter } from "@/server/api/router";
import { prisma } from "@/server/db/client";
import { importOpeningStock, validateStockImport, MAX_OPENING_STOCK_ROWS } from "@/server/services/stockImport";

export const runtime = "nodejs";

const validateBody = z.object({ items: z.array(z.unknown()).max(MAX_OPENING_STOCK_ROWS) });

export const { POST } = createRouter([
  {
    method: "POST",
    path: "validate",
    handler: async ({ body }) => NextResponse.json(validateStockImport(validateBody.parse(body).items)),
  },
  {
    method: "POST",
    path: "",
    handler: async ({ ctx, body }) => {
      const result = await importOpeningStock(ctx, body, prisma);
      return NextResponse.json({ success: true, ...result });
    },
  },
]);
