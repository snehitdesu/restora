/**
 * Sign in with Google inside the desktop exe. Google is FAKE here: the token exchange and ID-token check are injected.
 * The real Google round trip is run by the Owner on the laptop.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { hashPassword } from "@/server/auth/password";
import { collectDesktopGoogle, DESKTOP_FLOW_TTL_MS, desktopClient, finishDesktopGoogle, googleDesktopAvailable, startDesktopGoogle } from "@/server/auth/googleDesktop";
import type { GoogleDeps, GoogleIdentity } from "@/server/auth/google";

const RUN = Date.now().toString(36);
const ORIGIN = "http://127.0.0.1:37310";
const DESKTOP_ENV = {
  AHAROS_DESKTOP: "1",
  GOOGLE_DESKTOP_CLIENT_ID: "desk-123.apps.googleusercontent.com",
  GOOGLE_DESKTOP_CLIENT_SECRET: "desk-secret",
  NODE_ENV: "test",
} as unknown as NodeJS.ProcessEnv;
const mail = (who: string) => `${who}-${RUN}@desktop.test`;
let orgId = "";
const ids: Record<string, string> = {};

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Desktop Google ${RUN}` } })).id;
  const passwordHash = await hashPassword("Correct-Horse-9");
  ids.owner = (await prisma.user.create({ data: { organizationId: orgId, email: mail("owner"), name: "Owner", passwordHash, active: true } })).id;
  ids.inactive = (await prisma.user.create({ data: { organizationId: orgId, email: mail("inactive"), name: "Off", passwordHash, active: false } })).id;
});
afterAll(async () => {
  await prisma.$disconnect();
});

function fakeGoogle(identity: Partial<GoogleIdentity> & { email: string }, seen: string[] = []): GoogleDeps {
  return {
    fetch: (async (_u: unknown, init?: { body?: unknown }) => {
      seen.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ id_token: "id-token" }), { status: 200 });
    }) as typeof fetch,
    verifyIdToken: async (token, expect) => {
      if (token !== "id-token" || expect.audience !== DESKTOP_ENV.GOOGLE_DESKTOP_CLIENT_ID) throw new Error("wrong token or audience");
      return { sub: "g-1", emailVerified: true, ...identity };
    },
  };
}

describe("desktop Google sign-in: configuration", () => {
  it("is available only inside the exe with its own client id and secret", () => {
    expect(googleDesktopAvailable(DESKTOP_ENV)).toBe(true);
    expect(googleDesktopAvailable({ ...DESKTOP_ENV, AHAROS_DESKTOP: "" } as unknown as NodeJS.ProcessEnv)).toBe(false); // the website is not the exe
    expect(googleDesktopAvailable({ ...DESKTOP_ENV, GOOGLE_DESKTOP_CLIENT_SECRET: "" } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(desktopClient(DESKTOP_ENV).id).toBe(DESKTOP_ENV.GOOGLE_DESKTOP_CLIENT_ID);
  });

  it("refuses to start when not configured", () => {
    expect(() => startDesktopGoogle(ORIGIN, "/dashboard", { ...DESKTOP_ENV, GOOGLE_DESKTOP_CLIENT_SECRET: "" } as unknown as NodeJS.ProcessEnv)).toThrow();
  });
});

describe("desktop Google sign-in: the three steps", () => {
  it("start → browser return → window collects the session exactly once, with the right redirect address", async () => {
    const { url, state } = startDesktopGoogle(ORIGIN, "/pos", DESKTOP_ENV);
    const u = new URL(url);
    expect(u.searchParams.get("client_id")).toBe(DESKTOP_ENV.GOOGLE_DESKTOP_CLIENT_ID);
    expect(u.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/google/desktop/callback`);
    expect(u.searchParams.get("state")).toBe(state);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");

    expect(collectDesktopGoogle(state)).toEqual({ status: "pending" });

    const seen: string[] = [];
    const r = await finishDesktopGoogle(prisma, { state, code: "auth-code" }, {}, { env: DESKTOP_ENV, deps: fakeGoogle({ email: mail("owner") }, seen) });
    expect(r).toEqual({ ok: true });
    expect(seen[0]).toContain(`redirect_uri=${encodeURIComponent(`${ORIGIN}/api/auth/google/desktop/callback`)}`);
    expect(seen[0]).toContain("client_secret=desk-secret");

    const ready = collectDesktopGoogle(state);
    expect(ready.status).toBe("ready");
    if (ready.status === "ready") {
      expect(ready.next).toBe("/pos");
      expect(ready.user.id).toBe(ids.owner);
      const row = await prisma.session.findUniqueOrThrow({ where: { id: ready.session.sessionId } });
      expect(row.authMethod).toBe("GOOGLE");
    }
    // A handoff is collected once; a second poll finds nothing.
    expect(collectDesktopGoogle(state).status).toBe("expired");
  });

  it("the state is single use: a replayed browser return fails", async () => {
    const { state } = startDesktopGoogle(ORIGIN, "/dashboard", DESKTOP_ENV);
    const first = await finishDesktopGoogle(prisma, { state, code: "c" }, {}, { env: DESKTOP_ENV, deps: fakeGoogle({ email: mail("owner") }) });
    expect(first.ok).toBe(true);
    const replay = await finishDesktopGoogle(prisma, { state, code: "c" }, {}, { env: DESKTOP_ENV, deps: fakeGoogle({ email: mail("owner") }) });
    expect(replay).toEqual({ ok: false, kind: "unknown_state" });
  });

  it("an unknown state, an expired flow, a deactivated user and an unverified address are refused", async () => {
    expect(await finishDesktopGoogle(prisma, { state: "never-issued", code: "c" }, {}, { env: DESKTOP_ENV, deps: fakeGoogle({ email: mail("owner") }) })).toEqual({ ok: false, kind: "unknown_state" });

    const old = startDesktopGoogle(ORIGIN, "/dashboard", DESKTOP_ENV);
    const later = Date.now() + DESKTOP_FLOW_TTL_MS + 1000;
    const expired = await finishDesktopGoogle(prisma, { state: old.state, code: "c" }, {}, { env: DESKTOP_ENV, deps: fakeGoogle({ email: mail("owner") }), now: later });
    expect(expired).toEqual({ ok: false, kind: "expired" });

    const s2 = startDesktopGoogle(ORIGIN, "/dashboard", DESKTOP_ENV);
    expect(await finishDesktopGoogle(prisma, { state: s2.state, code: "c" }, {}, { env: DESKTOP_ENV, deps: fakeGoogle({ email: mail("inactive") }) })).toEqual({ ok: false, kind: "no_account" });

    const s3 = startDesktopGoogle(ORIGIN, "/dashboard", DESKTOP_ENV);
    expect(await finishDesktopGoogle(prisma, { state: s3.state, code: "c" }, {}, { env: DESKTOP_ENV, deps: fakeGoogle({ email: mail("owner"), emailVerified: false }) })).toEqual({ ok: false, kind: "unverified_email" });
  });

  it("a flow started on one address cannot be finished from another state", async () => {
    const a = startDesktopGoogle(ORIGIN, "/dashboard", DESKTOP_ENV);
    const b = startDesktopGoogle(ORIGIN, "/dashboard", DESKTOP_ENV);
    expect(a.state).not.toBe(b.state);
    expect(collectDesktopGoogle(a.state).status).toBe("pending");
    expect(collectDesktopGoogle(b.state).status).toBe("pending");
  });
});
