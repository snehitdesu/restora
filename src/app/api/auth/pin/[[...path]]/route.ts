/**
 * Shared-terminal staff PIN sign-in (server/auth/staffPin.ts).
 *
 * Public (no session, the lock screen): what terminal this browser is, who can sign in here, and the switch itself.
 * Every public route needs the terminal cookie, is Origin-checked and rate limited per IP, and the switch is also
 * limited per terminal. Authenticated: set your own PIN (password), lock the terminal, ask for an in-place approval,
 * and — behind a password step-up — enrol / revoke terminals and reset / revoke other people's PINs.
 */
import { NextResponse } from "next/server";
import { counterAutoLockMinutes } from "@/server/services/signInTimingSettings";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter } from "@/server/api/router";
import { clientIp, enforceRateLimit, RATE_POLICIES } from "@/server/api/rateLimit";
import { SESSION_COOKIE, TERMINAL_COOKIE } from "@/constants/auth";
import { sessionTtlSeconds } from "@/server/auth/session";
import { enrolTerminal, grantPinApproval, listPinProfiles, listTerminals, lockTerminal, requireTerminal, resetStaffPin, resolveTerminal, revokeStaffPin, revokeTerminal, setOwnPin, switchWithPin, terminalTtlMs } from "@/server/auth/staffPin";

export const runtime = "nodejs";

const secure = () => process.env.NODE_ENV === "production";
const meta = (req: Request) => ({ ip: clientIp(req), userAgent: req.headers.get("user-agent") ?? undefined });
const terminalToken = (req: { cookies: { get(name: string): { value: string } | undefined } }) => req.cookies.get(TERMINAL_COOKIE)?.value;

export const { GET, POST, PATCH, DELETE } = createRouter([
  // ---- lock screen (no session) ----
  { method: "GET", path: "terminal", public: true, rateLimit: RATE_POLICIES.pinPerIp, handler: async ({ req }) => {
    const t = await resolveTerminal(prisma, terminalToken(req));
    // autoLockMinutes: the Owner's counter auto-lock (null = never); only an enrolled counter learns it.
    return { terminal: t ? { id: t.id, name: t.name, outletId: t.outletId, autoLockMinutes: await counterAutoLockMinutes(prisma, t.organizationId) } : null };
  } },
  { method: "GET", path: "profiles", public: true, rateLimit: RATE_POLICIES.pinPerIp, handler: async ({ req }) => {
    const t = await requireTerminal(prisma, terminalToken(req));
    return { terminal: { id: t.id, name: t.name, outletId: t.outletId }, profiles: await listPinProfiles(prisma, t) };
  } },
  { method: "POST", path: "switch", public: true, rateLimit: RATE_POLICIES.pinPerIp, handler: async ({ req, body }) => {
    const t = await requireTerminal(prisma, terminalToken(req));
    await enforceRateLimit(RATE_POLICIES.pinPerTerminal, t.id);
    const { session, user } = await switchWithPin(prisma, t, body as never, meta(req), { replacesToken: req.cookies.get(SESSION_COOKIE)?.value });
    const res = NextResponse.json({ ok: true, data: { user, expiresAt: session.expiresAt, terminal: { id: t.id, name: t.name, outletId: t.outletId } } });
    res.cookies.set(SESSION_COOKIE, session.token, { httpOnly: true, sameSite: "lax", secure: secure(), path: "/", maxAge: sessionTtlSeconds() });
    return res;
  } },

  // ---- signed in ----
  { method: "POST", path: "set", access: "signed-in", /* sets the caller's own PIN after confirming the caller's password */ rateLimit: RATE_POLICIES.pinSetPerUser, handler: ({ user, body, req }) => setOwnPin(prisma, { userId: user.id, organizationId: user.organizationId }, body as never, meta(req)) },
  { method: "POST", path: "lock", access: "signed-in", /* locks the caller's own terminal session */ handler: async ({ req }) => {
    const t = await resolveTerminal(prisma, terminalToken(req));
    const out = await lockTerminal(prisma, req.cookies.get(SESSION_COOKIE)?.value, t, meta(req));
    const res = NextResponse.json({ ok: true, data: out });
    res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: secure(), path: "/", maxAge: 0 });
    return res;
  } },
  { method: "POST", path: "approve", access: "signed-in", /* the requester is the caller; the approver's permission and rank are checked against the approver's PIN */ rateLimit: RATE_POLICIES.pinPerIp, handler: async ({ ctx, req, body }) => {
    const t = await requireTerminal(prisma, terminalToken(req));
    await enforceRateLimit(RATE_POLICIES.pinPerTerminal, t.id);
    return grantPinApproval(prisma, t, ctx, body as never, meta(req));
  } },

  // ---- management (password step-up) ----
  { method: "GET", path: "terminals", permission: "outlet.manage", handler: ({ ctx, query }) => listTerminals(prisma, ctx, query) },
  { method: "POST", path: "terminals", permission: "outlet.manage", reauth: "settings.manage", handler: async ({ ctx, body, req }) => {
    const { terminal, token } = await enrolTerminal(prisma, ctx, body as never, meta(req));
    const res = NextResponse.json({ ok: true, data: { terminal } });
    res.cookies.set(TERMINAL_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: secure(), path: "/", maxAge: Math.floor(terminalTtlMs() / 1000) });
    return res;
  } },
  { method: "POST", path: "terminals/:id/revoke", permission: "outlet.manage", reauth: "settings.manage", handler: ({ ctx, params, req }) => revokeTerminal(prisma, ctx, params.id, meta(req)) },
  { method: "POST", path: "reset", permission: ["role.manage", "staff.manage"], reauth: "staff.manage", handler: ({ ctx, body, req }) => resetStaffPin(prisma, ctx, body as never, meta(req)) },
  { method: "POST", path: "revoke", permission: ["role.manage", "staff.manage"], reauth: "staff.manage", handler: ({ ctx, body, req }) => revokeStaffPin(prisma, ctx, z.object({ userId: z.string().min(1) }).strict().parse(body), meta(req)) },
], { resource: "auth-pin" });
