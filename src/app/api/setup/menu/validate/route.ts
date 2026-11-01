/**
 * Setup: Menu CSV validation
 * POST /api/setup/menu/validate
 */
import { NextRequest, NextResponse } from "next/server";
import { parseMenuCSV, validateMenuImport } from "@/server/services/menuImport";

export async function POST(req: NextRequest) {
  try {
    const { csv } = await req.json();

    if (!csv || !csv.trim()) {
      return NextResponse.json(
        { error: "CSV content is required" },
        { status: 400 }
      );
    }

    const items = parseMenuCSV(csv);
    const result = validateMenuImport(items);

    return NextResponse.json(result);
  } catch (error) {
    console.error("Menu validation error:", error);
    return NextResponse.json(
      { error: "Failed to validate menu CSV" },
      { status: 500 }
    );
  }
}
