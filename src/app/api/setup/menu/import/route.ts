/**
 * Setup: Menu import
 * POST /api/setup/menu/import
 */
import { NextRequest, NextResponse } from "next/server";
import { parseMenuCSV, validateMenuImport, importMenu } from "@/server/services/menuImport";
import { prisma } from "@/server/db/client";
import { getSessionOrNull } from "@/server/auth/session";
import { assertCan } from "@/server/auth/rbac";
import { NotFoundError, ValidationError } from "@/server/db/scope";

export async function POST(req: NextRequest) {
  try {
    const session = await getSessionOrNull();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const ctx = {
      userId: session.userId,
      organizationId: session.organizationId,
    };

    // Check permission
    await assertCan(ctx, "menu.manage");

    const { csv, outletId } = await req.json();

    if (!csv || !csv.trim()) {
      return NextResponse.json(
        { error: "CSV content is required" },
        { status: 400 }
      );
    }

    if (!outletId) {
      return NextResponse.json(
        { error: "Outlet ID is required" },
        { status: 400 }
      );
    }

    // Validate outlet exists and belongs to org
    const outlet = await prisma.outlet.findUnique({
      where: { id: outletId },
      select: { organizationId: true },
    });

    if (!outlet || outlet.organizationId !== ctx.organizationId) {
      return NextResponse.json(
        { error: "Outlet not found" },
        { status: 404 }
      );
    }

    // Parse and validate
    const items = parseMenuCSV(csv);
    const validation = validateMenuImport(items);

    if (validation.summary.invalid > 0 || validation.duplicates.length > 0) {
      return NextResponse.json(
        { error: "Validation failed", validation },
        { status: 400 }
      );
    }

    // Import
    const result = await importMenu(ctx, outletId, validation.valid);

    return NextResponse.json({
      success: true,
      categoriesCreated: new Set(validation.valid.map(i => i.categoryName)).size,
      itemsCreated: validation.valid.length,
      duplicatesSkipped: validation.duplicates.length,
    });
  } catch (error) {
    console.error("Menu import error:", error);
    if (error instanceof NotFoundError || error instanceof ValidationError) {
      return NextResponse.json(
        { error: error.message },
        { status: 400 }
      );
    }
    return NextResponse.json(
      { error: "Failed to import menu" },
      { status: 500 }
    );
  }
}
