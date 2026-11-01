/**
 * Setup: Recipe by ID
 * GET /api/setup/recipes/{id} - Get recipe
 * PUT /api/setup/recipes/{id} - Update recipe
 * POST /api/setup/recipes/{id}/approve - Approve recipe
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/server/db/client";
import { getSessionOrNull } from "@/server/auth/session";
import { assertCan } from "@/server/auth/rbac";
import { NotFoundError, ValidationError } from "@/server/db/scope";
import { D } from "@/domain/money";

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getSessionOrNull();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const recipe = await prisma.recipe.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        name: true,
        organizationId: true,
        menuItemId: true,
        versions: {
          orderBy: { version: "desc" },
          take: 1,
          select: {
            status: true,
            version: true,
            yieldQty: true,
            yieldUnit: true,
            costEstimate: true,
            lines: {
              select: {
                id: true,
                materialId: true,
                unitId: true,
                qty: true,
                wastagePct: true,
              },
            },
          },
        },
      },
    });

    if (!recipe || recipe.organizationId !== session.organizationId) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const version = recipe.versions[0];

    return NextResponse.json({
      id: recipe.id,
      name: recipe.name,
      menuItemId: recipe.menuItemId,
      version: version?.version || 0,
      status: version?.status || "DRAFT",
      yieldQty: version?.yieldQty.toString() || "0",
      yieldUnit: version?.yieldUnit || "",
      costEstimate: version?.costEstimate?.toString() || null,
      ingredients: version?.lines || [],
    });
  } catch (error) {
    console.error("Get recipe error:", error);
    return NextResponse.json(
      { error: "Failed to fetch recipe" },
      { status: 500 }
    );
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getSessionOrNull();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const ctx = {
      userId: session.userId,
      organizationId: session.organizationId,
    };

    await assertCan(ctx, "recipe.edit");

    const recipe = await prisma.recipe.findUnique({
      where: { id: params.id },
      select: { organizationId: true },
    });

    if (!recipe || recipe.organizationId !== session.organizationId) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const { yieldQty, yieldUnit, ingredients } = await req.json();

    // Get current version
    const currentVersion = await prisma.recipeVersion.findFirst({
      where: { recipeId: params.id, status: "DRAFT" },
      orderBy: { version: "desc" },
    });

    if (!currentVersion) {
      return NextResponse.json(
        { error: "No draft version to update" },
        { status: 400 }
      );
    }

    // Update yield if provided
    if (yieldQty || yieldUnit) {
      await prisma.recipeVersion.update({
        where: { id: currentVersion.id },
        data: {
          ...(yieldQty && { yieldQty: D(yieldQty) }),
          ...(yieldUnit && { yieldUnit }),
        },
      });
    }

    // Update ingredients if provided
    if (ingredients && Array.isArray(ingredients)) {
      // Delete existing lines
      await prisma.recipeVersionLine.deleteMany({
        where: { versionId: currentVersion.id },
      });

      // Create new lines
      for (const ing of ingredients) {
        if (!ing.materialId || !ing.qty) continue;

        await prisma.recipeVersionLine.create({
          data: {
            organizationId: session.organizationId,
            versionId: currentVersion.id,
            componentType: "MATERIAL",
            materialId: ing.materialId,
            unitId: ing.unitId,
            qty: D(ing.qty),
            wastagePct: ing.wastagePct || 0,
            lineNumber: ingredients.indexOf(ing),
          },
        });
      }
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Update recipe error:", error);
    return NextResponse.json(
      { error: "Failed to update recipe" },
      { status: 500 }
    );
  }
}
