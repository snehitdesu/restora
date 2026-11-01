/**
 * Setup: Create staff
 * POST /api/setup/staff
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/server/db/client";
import { getSessionOrNull } from "@/server/auth/session";
import { assertCan } from "@/server/auth/rbac";
import { NotFoundError, ValidationError } from "@/server/db/scope";
import { createUser } from "@/server/services/users";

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
    await assertCan(ctx, "users.invite");

    const { staff } = await req.json();

    if (!Array.isArray(staff) || staff.length === 0) {
      return NextResponse.json(
        { error: "Staff list is required" },
        { status: 400 }
      );
    }

    let staffCreated = 0;

    for (const member of staff) {
      if (!member.email || !member.name || !member.role) {
        continue; // Skip incomplete entries
      }

      try {
        // Check if user already exists
        const existing = await prisma.user.findFirst({
          where: { email: member.email },
          select: { id: true },
        });

        if (existing) {
          continue; // Skip if already exists
        }

        // Create user
        await createUser(ctx, {
          email: member.email,
          name: member.name,
          role: member.role,
        });

        staffCreated++;
      } catch (e) {
        console.error(`Failed to create staff ${member.email}:`, e);
        // Continue with next staff member
      }
    }

    return NextResponse.json({
      success: true,
      staffCreated,
      staffRequested: staff.length,
    });
  } catch (error) {
    console.error("Staff creation error:", error);
    return NextResponse.json(
      { error: "Failed to create staff" },
      { status: 500 }
    );
  }
}
