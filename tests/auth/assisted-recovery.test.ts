/**
 * Support-authorized Owner recovery (server/auth/assistedRecovery.ts): the path for an Owner with no recovery
 * codes, no reset email and no second owner. A request code alone does nothing; only an authorization signed by
 * the support key (here a throwaway test key) for that request, that email and an unexpired time replaces the
 * password. Also: the support tools (scripts/owner-recovery) produce exactly what the server accepts.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { prisma } from "@/server/db/client";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import { createSession, validateToken } from "@/server/auth/session";
import { ValidationError } from "@/server/db/scope";
import { generateRecoveryCodes } from "@/server/auth/recoveryCodes";
import { issuePasswordToken, findUsablePasswordToken } from "@/server/auth/passwordTokens";
import {
  base32Decode, base32Encode, completeOwnerRecovery, groupCode, newRecoveryRequest, recordRecoveryRequest, recoverySigningMessage, requestOwnerRecovery,
  setTrustedRecoveryKeysForTests, supportRecoveryAvailable, INVALID_AUTHORIZATION_MESSAGE, RECOVERY_REQUEST_TTL_MS, SUPPORT_RECOVERY_UNAVAILABLE_MESSAGE,
} from "@/server/auth/assistedRecovery";
import { OWNER_RECOVERY_PUBLIC_KEYS } from "@/server/auth/ownerRecoveryKey";
import { setSecurityMailer, type SecurityMailer } from "@/server/auth/securityMail";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { resetRateLimitStoreForTests } from "@/server/api/rateLimit";
import { POST as requestRoute } from "@/app/api/auth/recovery/assisted/request/route";
import { POST as completeRoute } from "@/app/api/auth/recovery/assisted/complete/route";

const RUN = Date.now().toString(36);
const GOOD = "Kitchen#Pass42";
const NEW = "Tandoor!Night77";
let orgId: string, outletA: string;
let n = 0;

const support = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");
const rawPublic = (k: KeyObject) => k.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");

async function makeUser(tag: string, memberships: Array<{ role: string; outletId: string | null }>, opts: { verified?: boolean } = {}) {
  const u = await prisma.user.create({
    data: { organizationId: orgId, email: `${tag}-${RUN}-${++n}@assist.test`, name: tag, passwordHash: await hashPassword(GOOD), lastLoginAt: new Date(), emailVerifiedAt: opts.verified ? new Date() : null },
  });
  for (const m of memberships) await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, outletId: m.outletId, role: m.role } });
  return u;
}
const owner = (tag: string, opts?: { verified?: boolean }) => makeUser(tag, [{ role: "OWNER", outletId: null }], opts);

/** What support does: sign (nonce, email, expiry) and hand back expiry + signature as one code. */
function authorize(requestCode: string, email: string, opts: { key?: KeyObject; expiresInMs?: number } = {}) {
  const nonce = requestCode.replace(/-/g, "");
  const exp = Math.floor((Date.now() + (opts.expiresInMs ?? 3_600_000)) / 1000);
  const sig = sign(null, recoverySigningMessage(nonce, email, exp), opts.key ?? support.privateKey);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(exp, 0);
  return groupCode(base32Encode(Buffer.concat([head, sig])));
}

/** Ask for a request the way the route does, and wait until it is stored. */
async function openRequest(email: string) {
  const issued = requestOwnerRecovery(prisma, { email });
  await settleAfterCommit();
  return issued;
}

const ip = () => `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
function req(pathname: string, body: unknown) {
  return new NextRequest(`http://localhost${pathname}`, { method: "POST", body: JSON.stringify(body), headers: { host: "localhost", "x-forwarded-for": ip() } });
}
async function json(res: Response) {
  return { status: res.status, body: await res.json() };
}
const audits = (userId: string, action: string) => prisma.auditLog.findMany({ where: { entityId: userId, action }, orderBy: { createdAt: "asc" } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Assist Org ${RUN}` } })).id;
  outletA = (await prisma.outlet.create({ data: { organizationId: orgId, code: `AS${RUN}`, name: "A" } })).id;
  setTrustedRecoveryKeysForTests([{ id: "test", publicKey: rawPublic(support.publicKey) }]);
});
afterEach(async () => {
  await settleAfterCommit();
  setSecurityMailer(undefined);
  setTrustedRecoveryKeysForTests([{ id: "test", publicKey: rawPublic(support.publicKey) }]);
  resetRateLimitStoreForTests();
});
afterAll(async () => {
  setTrustedRecoveryKeysForTests(undefined);
  await prisma.$disconnect();
});

describe("codes", () => {
  it("base32 round-trips, tolerates how people type, and rejects the wrong length or alphabet", () => {
    for (const len of [16, 68]) {
      const bytes = Buffer.from(Array.from({ length: len }, (_, i) => (i * 37 + 11) & 0xff));
      const text = base32Encode(bytes);
      expect(text).toMatch(/^[0-9A-HJKMNP-TV-Z]+$/);
      expect(base32Decode(text, len)?.equals(bytes)).toBe(true);
      expect(base32Decode(groupCode(text).toLowerCase().replace(/-/g, " - "), len)?.equals(bytes)).toBe(true);
      expect(base32Decode(text.slice(1), len)).toBeNull();
      expect(base32Decode(`U${text.slice(1)}`, len)).toBeNull();
    }
    const { nonce, issued } = newRecoveryRequest(new Date(0));
    expect(nonce).toHaveLength(26);
    expect(issued.requestCode).toMatch(/^([0-9A-Z]{4}-){6}[0-9A-Z]{2}$/);
    expect(issued.expiresAt.getTime()).toBe(RECOVERY_REQUEST_TTL_MS);
  });

  it("the shipped key list holds well-formed public keys only (never a private key)", () => {
    for (const k of OWNER_RECOVERY_PUBLIC_KEYS) {
      expect(Buffer.from(k.publicKey, "base64")).toHaveLength(32);
      expect(k.id).toMatch(/^[0-9a-f]{8}$/);
    }
    const source = fs.readFileSync(path.join(process.cwd(), "src/server/auth/ownerRecoveryKey.ts"), "utf8");
    expect(source).not.toMatch(/PRIVATE KEY/);
  });
});

describe("requesting", () => {
  it("stores a request only for an active organization-wide owner; the answer looks the same for anyone", async () => {
    const o = await owner("req");
    const mgr = await makeUser("reqmgr", [{ role: "MANAGER", outletId: outletA }]);
    const forOwner = await openRequest(o.email);
    const forManager = await openRequest(mgr.email);
    const forNobody = await openRequest(`nobody-${RUN}@assist.test`);
    for (const r of [forOwner, forManager, forNobody]) {
      expect(r.requestCode).toMatch(/^([0-9A-Z]{4}-){6}[0-9A-Z]{2}$/);
      expect(r.expiresAt.getTime()).toBeGreaterThan(Date.now());
    }
    expect(await prisma.ownerRecoveryRequest.count({ where: { userId: o.id } })).toBe(1);
    expect(await prisma.ownerRecoveryRequest.count({ where: { userId: mgr.id } })).toBe(0);
    expect(await audits(o.id, "OWNER_RECOVERY_REQUESTED")).toHaveLength(1);
    // Asking changes nothing about the account.
    const after = await prisma.user.findUniqueOrThrow({ where: { id: o.id } });
    expect(await verifyPassword(GOOD, after.passwordHash)).toBe(true);
  });

  it("a later request never cancels an earlier one (nobody can lock the owner out by asking); a verified owner is told each time", async () => {
    const sent: string[] = [];
    const mailer: SecurityMailer = { baseUrl: "https://restora.example", send: async (m) => { sent.push(m.subject); } };
    setSecurityMailer(mailer);
    const o = await owner("twice", { verified: true });
    const first = await openRequest(o.email);
    await openRequest(o.email); // somebody else asking, or the owner asking again
    expect(await prisma.ownerRecoveryRequest.count({ where: { userId: o.id, usedAt: null } })).toBe(2);
    expect(sent.filter((s) => s.includes("recovery was requested"))).toHaveLength(2);
    // The authorization support issued for the FIRST request still works...
    await expect(completeOwnerRecovery(prisma, { email: o.email, authorization: authorize(first.requestCode, o.email), newPassword: NEW })).resolves.toMatchObject({ email: o.email });
    // ...and once the account is recovered, every other open request is closed.
    expect(await prisma.ownerRecoveryRequest.count({ where: { userId: o.id, usedAt: null } })).toBe(0);
  });

  it("without a trusted key in the build the feature is off, and says so", async () => {
    setTrustedRecoveryKeysForTests([]);
    expect(supportRecoveryAvailable()).toBe(false);
    const o = await owner("off");
    expect(() => requestOwnerRecovery(prisma, { email: o.email })).toThrow(SUPPORT_RECOVERY_UNAVAILABLE_MESSAGE);
    await expect(completeOwnerRecovery(prisma, { email: o.email, authorization: "x", newPassword: NEW })).rejects.toThrow(SUPPORT_RECOVERY_UNAVAILABLE_MESSAGE);
  });
});

describe("completing", () => {
  it("a signed authorization sets the password once: sessions, links and old codes are revoked, the same account is kept, and it is audited", async () => {
    const o = await owner("ok");
    const { codes } = await generateRecoveryCodes(prisma, o.id);
    const session = await createSession(prisma, o.id);
    const link = await issuePasswordToken(prisma, { organizationId: orgId, userId: o.id, purpose: "RESET" });
    const before = { users: await prisma.user.count({ where: { organizationId: orgId } }), orgs: await prisma.organization.count() };
    const issued = await openRequest(o.email);
    const authorization = authorize(issued.requestCode, o.email);

    const res = await completeOwnerRecovery(prisma, { email: o.email.toUpperCase(), authorization, newPassword: NEW }, { ip: "10.1.1.1" });
    expect(res).toMatchObject({ email: o.email, sessionsRevoked: 1 });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: o.id } });
    expect(await verifyPassword(NEW, after.passwordHash)).toBe(true);
    expect(await verifyPassword(GOOD, after.passwordHash)).toBe(false);
    expect(after.id).toBe(o.id);
    expect({ users: await prisma.user.count({ where: { organizationId: orgId } }), orgs: await prisma.organization.count() }).toEqual(before);
    expect(await validateToken(prisma, session.token)).toBeNull();
    await expect(findUsablePasswordToken(prisma, link.token)).rejects.toBeInstanceOf(ValidationError);
    expect(await prisma.recoveryCode.count({ where: { userId: o.id } })).toBe(0);

    const [row] = await audits(o.id, "OWNER_RECOVERY_COMPLETED");
    const detail = JSON.parse(row.after!);
    expect(detail).toMatchObject({ authorizedByKey: "test", sessionsRevoked: 1, recoveryCodesDeleted: codes.length });
    expect(row.after).not.toContain(NEW);
    expect(row.after).not.toContain(authorization.replace(/-/g, ""));

    // Single use.
    await expect(completeOwnerRecovery(prisma, { email: o.email, authorization, newPassword: "Another#Pass99" })).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
    expect(await verifyPassword(NEW, (await prisma.user.findUniqueOrThrow({ where: { id: o.id } })).passwordHash)).toBe(true);
  });

  it("refuses every wrong authorization with the same message and leaves the password alone", async () => {
    const o = await owner("bad");
    const other = await owner("badother");
    const issued = await openRequest(o.email);
    const otherIssued = await openRequest(other.email);
    const attempts: Array<[string, string, string]> = [
      ["signed by a key the app does not trust", o.email, authorize(issued.requestCode, o.email, { key: stranger.privateKey })],
      ["signed for another email", o.email, authorize(issued.requestCode, other.email)],
      ["signed for another account's request", o.email, authorize(otherIssued.requestCode, o.email)],
      ["already expired", o.email, authorize(issued.requestCode, o.email, { expiresInMs: -60_000 })],
      ["not a code at all", o.email, "ABCD-EFGH"],
    ];
    for (const [why, email, authorization] of attempts) {
      await expect(completeOwnerRecovery(prisma, { email, authorization, newPassword: NEW }), why).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
    }
    await expect(completeOwnerRecovery(prisma, { email: `nobody-${RUN}@assist.test`, authorization: authorize(issued.requestCode, o.email), newPassword: NEW })).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
    await settleAfterCommit();
    expect(await verifyPassword(GOOD, (await prisma.user.findUniqueOrThrow({ where: { id: o.id } })).passwordHash)).toBe(true);
    expect((await audits(o.id, "OWNER_RECOVERY_FAILED")).length).toBe(attempts.length);
    expect(await audits(o.id, "OWNER_RECOVERY_COMPLETED")).toHaveLength(0);
  });

  it("a far-future expiry signed by support is still refused beyond the maximum lifetime", async () => {
    const o = await owner("far");
    const issued = await openRequest(o.email);
    const authorization = authorize(issued.requestCode, o.email, { expiresInMs: 30 * 24 * 3_600_000 });
    await expect(completeOwnerRecovery(prisma, { email: o.email, authorization, newPassword: NEW })).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
  });

  it("wrong codes are audited but never close the request: junk from a stranger can not keep the owner out", async () => {
    const o = await owner("lock");
    const issued = await openRequest(o.email);
    const wrong = authorize(issued.requestCode, o.email, { key: stranger.privateKey });
    for (let i = 0; i < 12; i++) {
      await expect(completeOwnerRecovery(prisma, { email: o.email, authorization: i % 2 ? wrong : "JUNK-CODE", newPassword: NEW })).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
    }
    await settleAfterCommit();
    expect(await verifyPassword(GOOD, (await prisma.user.findUniqueOrThrow({ where: { id: o.id } })).passwordHash)).toBe(true);
    expect(await audits(o.id, "OWNER_RECOVERY_FAILED")).toHaveLength(12);
    await expect(completeOwnerRecovery(prisma, { email: o.email, authorization: authorize(issued.requestCode, o.email), newPassword: NEW })).resolves.toMatchObject({ email: o.email });
  });

  it("an expired request is refused; a weak password is refused without wasting the authorization", async () => {
    const o = await owner("exp");
    const issued = await openRequest(o.email);
    const authorization = authorize(issued.requestCode, o.email);
    await expect(completeOwnerRecovery(prisma, { email: o.email, authorization, newPassword: "short" })).rejects.toBeInstanceOf(ValidationError);
    expect(await prisma.ownerRecoveryRequest.count({ where: { userId: o.id, usedAt: null } })).toBe(1);
    await prisma.ownerRecoveryRequest.updateMany({ where: { userId: o.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(completeOwnerRecovery(prisma, { email: o.email, authorization, newPassword: NEW })).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
  });

  it("is not an escalation path: an owner who was demoted or deactivated after asking cannot complete", async () => {
    const o = await owner("demoted");
    const issued = await openRequest(o.email);
    await prisma.membership.updateMany({ where: { userId: o.id }, data: { active: false } });
    await expect(completeOwnerRecovery(prisma, { email: o.email, authorization: authorize(issued.requestCode, o.email), newPassword: NEW })).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
    // A manager never gets a stored request, so even a (wrongly) signed authorization has nothing to match.
    const mgr = await makeUser("mgr", [{ role: "MANAGER", outletId: outletA }]);
    const mgrIssued = await openRequest(mgr.email);
    await expect(completeOwnerRecovery(prisma, { email: mgr.email, authorization: authorize(mgrIssued.requestCode, mgr.email), newPassword: NEW })).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
    // Storing a request for a non-owner is refused at the source too.
    expect(await recordRecoveryRequest(prisma, mgr.email, newRecoveryRequest().nonce, new Date(Date.now() + 1000))).toBe(false);
  });

  it("two simultaneous completions of one authorization: exactly one wins, and the account holds the winner's password", async () => {
    const o = await owner("race");
    const issued = await openRequest(o.email);
    const authorization = authorize(issued.requestCode, o.email);
    const passwords = ["Tandoor#Night101", "Monsoon#Curry202"];
    const results = await Promise.allSettled(passwords.map((newPassword) => completeOwnerRecovery(prisma, { email: o.email, authorization, newPassword })));
    const won = results.map((r, i) => (r.status === "fulfilled" ? i : -1)).filter((i) => i >= 0);
    expect(won, JSON.stringify(results.map((r) => (r.status === "rejected" ? String(r.reason?.message) : "ok")))).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    // The loser is refused as an invalid authorization, or as a write conflict the client retries (and is then refused): never applied.
    expect(String(lost.reason?.message)).toMatch(/do not match an open recovery request|Too many simultaneous updates|write conflict|deadlock|could not serialize/i);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: o.id } });
    expect(await verifyPassword(passwords[won[0]], after.passwordHash)).toBe(true);
    expect(await verifyPassword(passwords[1 - won[0]], after.passwordHash)).toBe(false);
    expect(await audits(o.id, "OWNER_RECOVERY_COMPLETED")).toHaveLength(1);
    expect(await prisma.ownerRecoveryRequest.count({ where: { userId: o.id, usedAt: null } })).toBe(0);
    // A retry by the loser changes nothing.
    await expect(completeOwnerRecovery(prisma, { email: o.email, authorization, newPassword: passwords[1 - won[0]] })).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
    expect(await verifyPassword(passwords[won[0]], (await prisma.user.findUniqueOrThrow({ where: { id: o.id } })).passwordHash)).toBe(true);
  });

  it("after one recovery succeeds, a second authorization that support had also signed is dead", async () => {
    const o = await owner("second");
    const first = await openRequest(o.email);
    const second = await openRequest(o.email);
    const authFirst = authorize(first.requestCode, o.email);
    const authSecond = authorize(second.requestCode, o.email);
    // The authorization picks its own request: the older one is consumed although a newer one is open.
    await completeOwnerRecovery(prisma, { email: o.email, authorization: authFirst, newPassword: NEW });
    const [done] = await audits(o.id, "OWNER_RECOVERY_COMPLETED");
    const firstRow = await prisma.ownerRecoveryRequest.findFirstOrThrow({ where: { userId: o.id, nonce: first.requestCode.replace(/-/g, "") } });
    expect(JSON.parse(done.after!).requestId).toBe(firstRow.id);
    // Every other open request of the account was closed with it, so the second authorization can no longer be used.
    await expect(completeOwnerRecovery(prisma, { email: o.email, authorization: authSecond, newPassword: "Second#Pass303" })).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
    expect(await verifyPassword(NEW, (await prisma.user.findUniqueOrThrow({ where: { id: o.id } })).passwordHash)).toBe(true);
    expect(await audits(o.id, "OWNER_RECOVERY_COMPLETED")).toHaveLength(1);
    // Nothing was created along the way: still one account with that email, in the same organization.
    expect(await prisma.user.count({ where: { email: o.email } })).toBe(1);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: o.id } })).organizationId).toBe(orgId);
  });

  it("an authorization for one owner's request never works for another account", async () => {
    const a = await owner("mine");
    const b = await owner("theirs");
    const issuedA = await openRequest(a.email);
    await openRequest(b.email);
    const authorization = authorize(issuedA.requestCode, a.email);
    await expect(completeOwnerRecovery(prisma, { email: b.email, authorization, newPassword: NEW })).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
    expect(await verifyPassword(GOOD, (await prisma.user.findUniqueOrThrow({ where: { id: b.id } })).passwordHash)).toBe(true);
    // And it still works for the account it was signed for.
    await completeOwnerRecovery(prisma, { email: a.email, authorization, newPassword: NEW });
  });
});

describe("routes", () => {
  it("request: uniform 200 for owner and unknown email, never cached, rate limited per email", async () => {
    const o = await owner("route");
    const known = await requestRoute(req("/api/auth/recovery/assisted/request", { email: o.email }));
    expect(known.headers.get("cache-control")).toBe("no-store");
    const a = await json(known);
    const b = await json(await requestRoute(req("/api/auth/recovery/assisted/request", { email: `ghost-${RUN}@assist.test` })));
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(Object.keys(a.body.data).sort()).toEqual(Object.keys(b.body.data).sort());
    let last = 200;
    for (let i = 0; i < 4; i++) last = (await requestRoute(req("/api/auth/recovery/assisted/request", { email: o.email }))).status;
    expect(last).toBe(429);
  });

  it("complete: sets the password with a valid authorization, 422 with the uniform message otherwise", async () => {
    const o = await owner("routeok");
    const issued = (await json(await requestRoute(req("/api/auth/recovery/assisted/request", { email: o.email })))).body.data;
    await settleAfterCommit();
    const bad = await json(await completeRoute(req("/api/auth/recovery/assisted/complete", { email: o.email, authorization: authorize(issued.requestCode, o.email, { key: stranger.privateKey }), newPassword: NEW })));
    expect(bad.status).toBe(422);
    expect(bad.body.error.message).toBe(INVALID_AUTHORIZATION_MESSAGE);
    const good = await json(await completeRoute(req("/api/auth/recovery/assisted/complete", { email: o.email, authorization: authorize(issued.requestCode, o.email), newPassword: NEW })));
    expect(good.status).toBe(200);
    expect(good.body.data).toMatchObject({ email: o.email });
    expect(await verifyPassword(NEW, (await prisma.user.findUniqueOrThrow({ where: { id: o.id } })).passwordHash)).toBe(true);
  });
});

describe("support tools (scripts/owner-recovery)", () => {
  const node = process.execPath;
  const script = (name: string) => path.join(process.cwd(), "scripts", "owner-recovery", name);

  it("keygen + authorize produce a code the server accepts, keep a ledger, and refuse unsafe use", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restora-recovery-key-"));
    try {
      execFileSync(node, [script("keygen.mjs"), "--out", dir], { stdio: "pipe" });
      const pub = JSON.parse(fs.readFileSync(path.join(dir, "owner-recovery-public.json"), "utf8")) as { id: string; publicKey: string };
      expect(pub.id).toMatch(/^[0-9a-f]{8}$/);
      expect(Buffer.from(pub.publicKey, "base64")).toHaveLength(32);
      // A second run must not replace the key.
      expect(() => execFileSync(node, [script("keygen.mjs"), "--out", dir], { stdio: "pipe" })).toThrow();
      // A key may not be created inside the repository.
      expect(() => execFileSync(node, [script("keygen.mjs"), "--out", path.join(process.cwd(), "tests", `key-${RUN}`)], { stdio: "pipe" })).toThrow();
      expect(fs.existsSync(path.join(process.cwd(), "tests", `key-${RUN}`, "owner-recovery-private.pem"))).toBe(false);
      fs.rmSync(path.join(process.cwd(), "tests", `key-${RUN}`), { recursive: true, force: true });

      setTrustedRecoveryKeysForTests([pub]);
      const o = await owner("cli");
      const issued = await openRequest(o.email);
      const key = path.join(dir, "owner-recovery-private.pem");
      // Without --yes and without a typed YES nothing is signed.
      expect(() => execFileSync(node, [script("authorize.mjs"), "--key", key, "--request", issued.requestCode, "--email", o.email], { input: "no\n", stdio: "pipe" })).toThrow();
      const authorization = execFileSync(node, [script("authorize.mjs"), "--key", key, "--request", issued.requestCode.toLowerCase(), "--email", o.email.toUpperCase(), "--hours", "2", "--ticket", "T-1", "--yes"], { stdio: "pipe" }).toString().trim();
      expect(authorization).toMatch(/^([0-9A-Z]{4}-)+[0-9A-Z]{1,4}$/);
      await expect(completeOwnerRecovery(prisma, { email: o.email, authorization, newPassword: NEW })).resolves.toMatchObject({ email: o.email });

      const ledger = fs.readFileSync(path.join(dir, "owner-recovery-ledger.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(ledger).toHaveLength(1);
      expect(ledger[0]).toMatchObject({ email: o.email, key: pub.id, ticket: "T-1" });
      expect(JSON.stringify(ledger)).not.toContain(authorization.replace(/-/g, ""));
      // The audit row and the ledger name the same authorization.
      const [row] = await audits(o.id, "OWNER_RECOVERY_COMPLETED");
      expect(JSON.parse(row.after!).authorizationFingerprint).toBe(ledger[0].authorizationFingerprint);
      expect(() => execFileSync(node, [script("authorize.mjs"), "--key", key, "--request", "ABCD", "--email", o.email, "--yes"], { stdio: "pipe" })).toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
