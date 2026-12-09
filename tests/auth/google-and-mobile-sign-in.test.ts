/**
 * Sign in with Google (existing accounts only) and sign in with a mobile number (Petpooja-style identifier).
 * Google's servers are never called: the token exchange and the ID-token verification are injected.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { hashPassword } from "@/server/auth/password";
import { completeSignInWithCode, isMobileIdentifier, loginSchema, loginWithPassword, SignInFailedError } from "@/server/auth/login";
import { beginTwoFactorSetup, confirmTwoFactorSetup } from "@/server/auth/twoFactor";
import { base32Decode, hotp, totpStep } from "@/server/auth/totp";
import { hashToken } from "@/server/auth/session";
import {
  beginGoogleSignIn,
  completeGoogleSignIn,
  GOOGLE_ERROR_MESSAGES,
  GoogleSignInFailure,
  googleRedirectUri,
  googleSignInAvailable,
  readFlowCookie,
  sameState,
  type GoogleDeps,
  type GoogleIdentity,
} from "@/server/auth/google";

const RUN = Date.now().toString(36);
const PASSWORD = "Correct-Horse-9";
const mail = (who: string) => `${who}-${RUN}@google.test`;
const ENV = { GOOGLE_CLIENT_ID: "client-123.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "secret", NODE_ENV: "test" } as NodeJS.ProcessEnv;
let orgId = "";
const ids: Record<string, string> = {};
// Distinct mobile suffix per run so parallel or repeated runs never collide.
const tail = String(Date.now()).slice(-6);
const MOBILE = `98${tail}12`; // 10 digits
const SHARED = `97${tail}34`;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Google Org ${RUN}` } })).id;
  const passwordHash = await hashPassword(PASSWORD);
  const mk = (who: string, data: { active?: boolean; phone?: string | null } = {}) =>
    prisma.user.create({ data: { organizationId: orgId, email: mail(who), name: who, passwordHash, active: data.active ?? true, phone: data.phone ?? null } });
  ids.owner = (await mk("owner", { phone: `+91 ${MOBILE.slice(0, 5)} ${MOBILE.slice(5)}` })).id;
  ids.inactive = (await mk("inactive", { active: false })).id;
  ids.shareA = (await mk("share-a", { phone: SHARED })).id;
  ids.shareB = (await mk("share-b", { phone: `0${SHARED}` })).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

function deps(identity: Partial<GoogleIdentity> & { email: string }, opts: { tokenOk?: boolean; verifyThrows?: boolean } = {}): GoogleDeps & { seen: Array<{ body: string }> } {
  const seen: Array<{ body: string }> = [];
  return {
    seen,
    fetch: (async (_url: unknown, init?: { body?: unknown }) => {
      seen.push({ body: String(init?.body ?? "") });
      return new Response(JSON.stringify(opts.tokenOk === false ? { error: "invalid_grant" } : { id_token: "id-token" }), { status: opts.tokenOk === false ? 400 : 200 });
    }) as typeof fetch,
    verifyIdToken: async (token, expect) => {
      if (opts.verifyThrows) throw new Error("bad signature");
      if (token !== "id-token" || expect.audience !== ENV.GOOGLE_CLIENT_ID) throw new Error("unexpected verify call");
      return { sub: "g-1", emailVerified: true, ...identity };
    },
  };
}

const flow = { state: "s", nonce: "n", verifier: "v".repeat(64), next: "/dashboard" };

describe("Sign in with Google", () => {
  it("is offered only when configured, and never in RESTORA Desktop", () => {
    expect(googleSignInAvailable({} as NodeJS.ProcessEnv)).toBe(false);
    expect(googleSignInAvailable({ GOOGLE_CLIENT_ID: "x" } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(googleSignInAvailable(ENV)).toBe(true);
    expect(googleSignInAvailable({ ...ENV, AHAROS_DESKTOP: "1" })).toBe(false);
  });

  it("starts with state, nonce and an S256 PKCE challenge; the flow cookie round-trips", () => {
    const { url, cookie } = beginGoogleSignIn("https://r.example/api/auth/google/callback", "/pos", ENV);
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("client_id")).toBe(ENV.GOOGLE_CLIENT_ID);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("scope")).toBe("openid email profile");
    const f = readFlowCookie(cookie)!;
    expect(f.next).toBe("/pos");
    expect(u.searchParams.get("state")).toBe(f.state);
    expect(u.searchParams.get("nonce")).toBe(f.nonce);
    expect(u.searchParams.get("code_challenge")).not.toBe(f.verifier); // the verifier itself never leaves the server
    expect(readFlowCookie("garbage")).toBeNull();
    expect(sameState(f.state, f.state)).toBe(true);
    expect(sameState(f.state, `${f.state}x`)).toBe(false);
  });

  it("uses the configured public address for the redirect URI in production, never the request Host", () => {
    expect(googleRedirectUri("https://evil.example", { ...ENV, NODE_ENV: "production", PUBLIC_BASE_URL: "https://app.restora.in/" })).toBe("https://app.restora.in/api/auth/google/callback");
    expect(() => googleRedirectUri("https://evil.example", { ...ENV, NODE_ENV: "production" })).toThrow();
    expect(googleRedirectUri("http://localhost:3000", ENV)).toBe("http://localhost:3000/api/auth/google/callback");
    expect(googleRedirectUri("x", { ...ENV, GOOGLE_REDIRECT_URI: "https://fixed.example/cb" })).toBe("https://fixed.example/cb");
  });

  it("opens an ordinary RESTORA session (hashed token, audited) for an active user with the verified address", async () => {
    const d = deps({ email: mail("owner").toUpperCase() });
    const done = await completeGoogleSignIn(prisma, { code: "c", redirectUri: "https://r/cb", flow }, { ip: "1.2.3.4" }, { env: ENV, deps: d });
    if (!("session" in done)) throw new Error("expected a session");
    const { session, user } = done;
    expect(user.id).toBe(ids.owner);
    expect(d.seen[0].body).toContain("code_verifier=" + flow.verifier);
    const row = await prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(session.token) } });
    expect(row).toMatchObject({ userId: ids.owner, authMethod: "GOOGLE" });
    expect(await prisma.session.count({ where: { tokenHash: session.token } })).toBe(0); // never stored raw
    const audit = await prisma.auditLog.findFirst({ where: { organizationId: orgId, action: "LOGIN", entityId: ids.owner }, orderBy: { createdAt: "desc" } });
    expect(audit?.after).toContain('"method":"GOOGLE"');
  });

  it("refuses: no account, a deactivated account, an unverified Google address, a bad exchange or token", async () => {
    const run = (d: GoogleDeps) => completeGoogleSignIn(prisma, { code: "c", redirectUri: "https://r/cb", flow }, {}, { env: ENV, deps: d });
    const kind = async (p: Promise<unknown>) => p.then(() => "opened", (e) => (e instanceof GoogleSignInFailure ? e.kind : String(e)));
    const before = await prisma.session.count({ where: { user: { organizationId: orgId } } });
    expect(await kind(run(deps({ email: `stranger-${RUN}@gmail.com` })))).toBe("no_account");
    expect(await kind(run(deps({ email: mail("inactive") })))).toBe("no_account");
    expect(await kind(run(deps({ email: mail("owner"), emailVerified: false })))).toBe("unverified_email");
    expect(await kind(run(deps({ email: mail("owner") }, { tokenOk: false })))).toBe("exchange");
    expect(await kind(run(deps({ email: mail("owner") }, { verifyThrows: true })))).toBe("token");
    expect(await kind(completeGoogleSignIn(prisma, { code: "c", redirectUri: "x", flow }, {}, { env: {} as NodeJS.ProcessEnv, deps: deps({ email: mail("owner") }) }))).toBe("not_configured");
    expect(await prisma.session.count({ where: { user: { organizationId: orgId } } })).toBe(before);
  });

  it("someone with two-step sign-in: Google leads to the code step (website) and the session records Google", async () => {
    const u = await prisma.user.create({ data: { organizationId: orgId, email: mail("two-step"), name: "Two-step owner", passwordHash: await hashPassword(PASSWORD) } });
    const { secret } = await beginTwoFactorSetup(prisma, { id: u.id, organizationId: orgId, email: u.email });
    const at = new Date(Date.now() - 120_000);
    await confirmTwoFactorSetup(prisma, { id: u.id, organizationId: orgId }, hotp(base32Decode(secret), totpStep(at)), {}, at);
    const before = await prisma.session.count({ where: { userId: u.id } });

    const done = await completeGoogleSignIn(prisma, { code: "c", redirectUri: "https://r/cb", flow }, {}, { env: ENV, deps: deps({ email: mail("two-step") }), twoStep: "challenge" });
    expect("twoFactor" in done).toBe(true);
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(before);

    const token = (done as { twoFactor: { token: string } }).twoFactor.token;
    const { session } = await completeSignInWithCode(prisma, { token, code: hotp(base32Decode(secret), totpStep(new Date())) });
    expect(await prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(session.token) } })).toMatchObject({ userId: u.id, authMethod: "GOOGLE" });

    // The desktop app's window has no code step: it is refused with a message to use the password and the code.
    const refused = await completeGoogleSignIn(prisma, { code: "c", redirectUri: "https://r/cb", flow }, {}, { env: ENV, deps: deps({ email: mail("two-step") }), twoStep: "refuse" }).then(() => "opened", (e) => (e instanceof GoogleSignInFailure ? e.kind : String(e)));
    expect(refused).toBe("two_step");
    expect(GOOGLE_ERROR_MESSAGES.two_step).toMatch(/email and password, then the code/);
  });
});

describe("sign in with a mobile number", () => {
  it("accepts an email or a 10–15 digit mobile number as the identifier", () => {
    expect(isMobileIdentifier("+91 98765 43210")).toBe(true);
    expect(isMobileIdentifier("098765-43210")).toBe(true);
    expect(isMobileIdentifier("12345")).toBe(false);
    expect(isMobileIdentifier("a@b.co")).toBe(false);
    expect(loginSchema.safeParse({ email: "a@b.co", password: "x" }).success).toBe(true);
    expect(loginSchema.safeParse({ email: "9876543210", password: "x" }).success).toBe(true);
    expect(loginSchema.safeParse({ email: "not-an-email", password: "x" }).success).toBe(false);
  });

  it("signs in the one user whose saved number matches, whatever the formatting", async () => {
    for (const typed of [MOBILE, `+91${MOBILE}`, `${MOBILE.slice(0, 5)}-${MOBILE.slice(5)}`]) {
      const { user } = await loginWithPassword(prisma, { email: typed, password: PASSWORD });
      expect(user.id).toBe(ids.owner);
    }
  });

  it("a wrong password, an unknown number or a number shared by two users answers like any failed sign-in", async () => {
    const fails = (email: string, password = PASSWORD) => expect(loginWithPassword(prisma, { email, password })).rejects.toBeInstanceOf(SignInFailedError);
    await fails(MOBILE, "wrong-password-1");
    await fails(`99${tail}99`);
    await fails(SHARED); // two accounts carry it: nobody is signed in by number; email still works
    const { user } = await loginWithPassword(prisma, { email: mail("share-a"), password: PASSWORD });
    expect(user.id).toBe(ids.shareA);
  });
});
