/**
 * Setup: Opening stock
 * POST /api/setup/opening-stock/validate - Validate entries
 * POST /api/setup/opening-stock/import - Import to ledger
 */
import { NextRequest, NextResponse } from "next/server";
import { validateStockImport, importOpeningStock } from "@/server/services/stockImport";
import { prisma } from "@/server/db/client";
import { getSessionOrNull } from "@/server/auth/session";
import { assertCan } from "@/server/auth/rbac";
import { NotFoundError, ValidationError } from "@/server/db/scope";
import { type StockImportItem } from "@/server/services/stockImport";

export async function POST(req: NextRequest) {
  const pathname = req.nextUrl.pathname;

  if (pathname.endsWith("/validate")) {
    return handleValidate(req);
  } else {
    return handleImport(req);
  }
}

async function handleValidate(req: NextRequest) {
  try {
    const { items } = await req.json();

    if (!Array.isArray(items)) {
      return NextResponse.json(
        { error: "Items must be an array" },
        { status: 400 }
      );
    }

    const result = validateStockImport(items);

    return NextResponse.json(result);
  } catch (error) {
    console.error("Stock validation error:", error);
    return NextResponse.json(
      { error: "Failed to validate stock" },
      { status: 500 }
    );
  }
}

async function handleImport(req: NextRequest) {
  try {
    const session = await getSessionOrNull();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const ctx = {
      userId: session.userId,
      organizationId: session.organizationId,
    };

    await assertCan(ctx, "inventory.manage");

    const { items, outletId } = await req.json();

    if (!outletId) {
      return NextResponse.json(
        { error: "Outlet ID is required" },
        { status: 400 }
      );
    }

    // Verify outlet
    const outlet = await prisma.outlet.findUnique({
      where: { id: outletId },
      select: { organizationId: true },
    });

    if (!outlet || outlet.organizationId !== session.organizationId) {
      return NextResponse.json({ error: "Outlet not found" }, { status: 404 });
    }

    // Validate first
    const validation = validateStockImport(items);
    if (validation.summary.invalid > 0) {
      return NextResponse.json(
        { error: "Validation failed", validation },
        { status: 400 }
      );
    }

    // Import
    const result = await importOpeningStock(ctx, outletId, validation.valid);

    return NextResponse.json({
      success: true,
      importedCount: result.importedCount,
      totalValue: result.totalValue,
      missingMaterials: result.itemsWithMissingMaterials,
    });
  } catch (error) {
    console.error("Stock import error:", error);
    return NextResponse.json(
      { error: "Failed to import stock" },
      { status: 500 }
    );
  }
}
