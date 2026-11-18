/** Desktop exe, step 1: the app window asks for Google's address to open in the system browser. */
import { NextResponse, type NextRequest } from "next/server";
import { safeReturnPath } from "@/constants/auth";
import { startDesktopGoogle } from "@/server/auth/googleDesktop";
import { GoogleSignInFailure } from "@/server/auth/google";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  let body: { next?: unknown } = {};
  try { body = (await req.json()) as typeof body; } catch { /* empty body is fine */ }
  try {
    const next = safeReturnPath(typeof body.next === "string" ? body.next : null);
    const { url, state } = startDesktopGoogle(req.nextUrl.origin, next);
    return NextResponse.json({ ok: true, url, state });
  } catch (e) {
    const kind = e instanceof GoogleSignInFailure ? e.kind : "exchange";
    return NextResponse.json({ ok: false, error: kind }, { status: kind === "not_configured" ? 404 : 503 });
  }
}
