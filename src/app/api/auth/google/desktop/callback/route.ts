/** Desktop exe, step 2: the SYSTEM BROWSER returns here from Google (on this laptop's loopback address). */
import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { finishDesktopGoogle } from "@/server/auth/googleDesktop";
import { GOOGLE_ERROR_MESSAGES, type GoogleSignInError } from "@/server/auth/google";
import { clientIp } from "@/server/api/rateLimit";

export const runtime = "nodejs";

const page = (title: string, text: string, status = 200) =>
  new NextResponse(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
      `<body style="font-family:system-ui,sans-serif;background:#fffcf6;color:#24180f;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">` +
      `<main style="max-width:420px;padding:24px;text-align:center"><h1 style="font-size:22px">${title}</h1><p style="font-size:16px;line-height:1.5">${text}</p></main></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  if (p.get("error")) return page("Sign-in cancelled", "No changes were made. Return to RESTORA and try again, or use your email and password.", 400);
  const state = p.get("state") ?? "";
  const code = p.get("code") ?? "";
  if (!state || !code) return page("Sign-in could not start", "Return to RESTORA and press Sign in with Google again.", 400);
  const r = await finishDesktopGoogle(prisma, { state, code }, { ip: clientIp(req), userAgent: req.headers.get("user-agent") ?? undefined });
  if (r.ok) return page("You're signed in", "You can close this tab and return to RESTORA.");
  const message = r.kind === "expired" || r.kind === "unknown_state" ? GOOGLE_ERROR_MESSAGES.state : GOOGLE_ERROR_MESSAGES[r.kind as GoogleSignInError] ?? GOOGLE_ERROR_MESSAGES.exchange;
  return page("Sign-in did not work", message, 400);
}
