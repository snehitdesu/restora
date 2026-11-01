/**
 * Setup: Mark setup complete
 * POST /api/setup/complete
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/server/db/client";
import { getSessionOrNull } from "@/server/auth/session";
import { NotFoundError } from "@/server/db/scope";

export async function POST(req: NextRequest) {
  try {
    const session = await getSessionOrNull();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Mark organization setup as complete
    const org = await prisma.organization.update({
      where: { id: session.organizationId },
      data: { setupCompletedAt: new Date() },
      select: { id: true, setupCompletedAt: true },
    });

    return NextResponse.json({
      success: true,
      setupCompletedAt: org.setupCompletedAt,
    });
  } catch (error) {
    console.error("Setup complete error:", error);
    return NextResponse.json(
      { error: "Failed to complete setup" },
      { status: 500 }
    );
  }
}
