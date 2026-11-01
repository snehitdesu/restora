/**
 * Setup: Recipe management
 * GET /api/setup/recipes - List recipes
 * POST /api/setup/recipes - Create draft recipe
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/server/db/client";
import { getSessionOrNull } from "@/server/auth/session";
import { assertCan } from "@/server/auth/rbac";
import { ValidationError } from "@/server/db/scope";
import { D } from "@/domain/money";

export async function GET(req: NextRequest) {
  try {
    const session = await getSessionOrNull();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const recipes = await prisma.recipe.findMany({
      where: { organizationId: session.organizationId },
      select: {
        id: true,
        name: true,
        menuItem: { select: { id: true, name: true } },
        versions: {
          orderBy: { version: "desc" },
          take: 1,
          select: { status: true, version: true },
        },
      },
    });

    return NextResponse.json({
      recipes: recipes.map(r => ({
        id: r.id,
        name: r.name,
        menuItemId: r.menuItem?.id,
        menuItemName: r.menuItem?.name,
        latestStatus: r.versions[0]?.status || "DRAFT",
        latestVersion: r.versions[0]?.version || 0,
      })),
    });
  } catch (error) {
    console.error("Get recipes error:", error);
    return NextResponse.json(
      { error: "Failed to fetch recipes" },
      { status: 500 }
    );
  }
}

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

    await assertCan(ctx, "recipe.edit");

    const { name, menuItemId, yieldQty, yieldUnit, description } =
      await req.json();

    if (!name || !yieldQty || !yieldUnit) {
      return NextResponse.json(
        { error: "name, yieldQty, and yieldUnit are required" },
        { status: 400 }
      );
    }

    if (yieldQty <= 0) {
      return NextResponse.json(
        { error: "yieldQty must be positive" },
        { status: 400 }
      );
    }

    // Create recipe and draft version
    const recipe = await prisma.recipe.create({
      data: {
        organizationId: session.organizationId,
        name,
        menuItemId,
        description,
        active: true,
        versions: {
          create: {
            organizationId: session.organizationId,
            version: 1,
            status: "DRAFT",
            effectiveFrom: new Date(),
            yieldQty: D(yieldQty),
            yieldUnit,
            costEstimate: null,
            approvedAt: null,
            approvedBy: null,
          },
        },
      },
      include: { versions: true },
    });

    return NextResponse.json({
      id: recipe.id,
      name: recipe.name,
      menuItemId: recipe.menuItemId,
      status: "DRAFT",
      version: 1,
      yieldQty,
      yieldUnit,
    });
  } catch (error) {
    console.error("Create recipe error:", error);
    return NextResponse.json(
      { error: "Failed to create recipe" },
      { status: 500 }
    );
  }
}
