/**
 * Desktop exe, step 3: the app window collects its session. Only the window that started the flow knows the state,
 * and a handoff can be collected once.
 */
import { NextResponse, type NextRequest } from "next/server";
import { collectDesktopGoogle } from "@/server/auth/googleDesktop";
import { sessionCookieOptions, SESSION_COOKIE } from "@/server/auth/cookies";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  let body: { state?: unknown } = {};
  try { body = (await req.json()) as typeof body; } catch { /* handled below */ }
  const state = typeof body.state === "string" ? body.state : "";
  if (!state) return NextResponse.json({ ok: false, error: "state" }, { status: 400 });
  const r = collectDesktopGoogle(state);
  if (r.status !== "ready") return NextResponse.json({ ok: true, status: r.status });
  const res = NextResponse.json({ ok: true, status: "ready", user: { name: r.user.name, email: r.user.email }, next: r.next });
  res.cookies.set(SESSION_COOKIE, r.session.token, sessionCookieOptions(r.session.expiresAt));
  return res;
}
