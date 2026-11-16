/**
 * Gap 7A / acceptance row A-27: what rotating AUTH_SECRET actually does.
 *
 * AUTH_SECRET is NOT a session-signing key in RESTORA. Sessions, reset / setup links, recovery codes and device or
 * terminal credentials are random tokens stored as SHA-256 (or bcrypt for PINs) — none is derived from AUTH_SECRET.
 * Its users are (grep of src/, 2026-11-16):
 *   1. server/auth/login.ts signInSubjectRef        — keyed reference in failed-sign-in log lines (AUTH-04)
 *   2. server/services/consent.ts unsubKey          — marketing unsubscribe link signatures
 *   3. server/services/guestOrdering.ts accessHmacKey — guest order access keys (cached per process)
 *   4. server/integrations/secrets.ts key           — integration-secret encryption, ONLY when INTEGRATION_SECRETS_KEY is unset
 *
 * So rotation must be understood as: it logs NOBODY out and grants nothing; it breaks the four uses above in the ways
 * pinned below. Policy: docs/security/AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md §A-27 (rotation policy).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { createSession, hashToken, revokeToken, validateSession } from "@/server/auth/session";
import { findUsablePasswordToken, issuePasswordToken } from "@/server/auth/passwordTokens";
import { hashRecoveryCode } from "@/server/auth/recoveryCodes";
import { signInSubjectRef } from "@/server/auth/login";
import { decryptSecret, encryptSecret } from "@/server/integrations/secrets";
import { unsubscribeInfo, unsubscribeToken } from "@/server/services/consent";

const RUN = Date.now().toString(36);
const SECRET_A = "rotation-test-secret-A-0123456789abcdefghijklmnop";
const SECRET_B = "rotation-test-secret-B-0123456789abcdefghijklmnop";
let orgId: string, userId: string, customerId: string;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Rotation Org ${RUN}` } })).id;
  userId = (await prisma.user.create({ data: { organizationId: orgId, email: `rot-${RUN}@rotation.test`, name: "Rot", passwordHash: "x" } })).id;
  customerId = (await prisma.customer.create({ data: { organizationId: orgId, name: "Guest" } })).id;
});
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(async () => { await prisma.$disconnect(); });

const rotate = (to: string) => vi.stubEnv("AUTH_SECRET", to);

describe("sessions are independent of AUTH_SECRET", () => {
  it("a session created under the old secret stays valid after rotation (rotation is NOT a logout)", async () => {
    rotate(SECRET_A);
    const { token } = await createSession(prisma, userId);
    const stored = (await prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } })).tokenHash;
    rotate(SECRET_B);
    expect(hashToken(token)).toBe(stored); // the at-rest digest does not involve the secret
    expect((await validateSession(prisma, token))?.userId).toBe(userId);
  });

  it("new sessions are created and validated normally under the new secret", async () => {
    rotate(SECRET_B);
    const { token } = await createSession(prisma, userId);
    expect((await validateSession(prisma, token))?.userId).toBe(userId);
  });

  it("no privilege is retained or regained: a session revoked before rotation stays revoked after it", async () => {
    rotate(SECRET_A);
    const { token } = await createSession(prisma, userId);
    expect(await revokeToken(prisma, token)).toBe(true);
    rotate(SECRET_B);
    expect(await validateSession(prisma, token)).toBeNull();
    // ...and an old session can still be ended explicitly after rotation (the control for a suspected compromise).
    rotate(SECRET_A);
    const other = await createSession(prisma, userId);
    rotate(SECRET_B);
    expect(await revokeToken(prisma, other.token)).toBe(true);
    expect(await validateSession(prisma, other.token)).toBeNull();
  });
});

describe("recovery is independent of AUTH_SECRET", () => {
  it("a reset link issued under the old secret is still usable after rotation", async () => {
    rotate(SECRET_A);
    const issued = await issuePasswordToken(prisma, { organizationId: orgId, userId, purpose: "RESET" });
    rotate(SECRET_B);
    expect((await findUsablePasswordToken(prisma, issued.token)).userId).toBe(userId);
  });

  it("recovery-code digests do not use the secret", () => {
    rotate(SECRET_A);
    const a = hashRecoveryCode(userId, "ABCD2345EFGH");
    rotate(SECRET_B);
    expect(hashRecoveryCode(userId, "ABCD2345EFGH")).toBe(a);
  });
});

describe("what rotation DOES change", () => {
  it("failed-sign-in log references change (old and new log lines no longer correlate; no functional effect)", () => {
    rotate(SECRET_A);
    const a = signInSubjectRef("someone@rotation.test");
    rotate(SECRET_B);
    const b = signInSubjectRef("someone@rotation.test");
    expect(a).not.toBe(b);
    expect(b).toMatch(/^[0-9a-f]{16}$/);
    expect(signInSubjectRef("someone@rotation.test")).toBe(b); // stable under one secret
  });

  it("unsubscribe links signed under the old secret stop verifying (null → the invalid-link page); new links work", async () => {
    rotate(SECRET_A);
    const old = unsubscribeToken(customerId, "SMS");
    expect((await unsubscribeInfo(prisma, old))?.customerId).toBe(customerId);
    rotate(SECRET_B);
    expect(await unsubscribeInfo(prisma, old)).toBeNull();
    expect((await unsubscribeInfo(prisma, unsubscribeToken(customerId, "SMS")))?.customerId).toBe(customerId);
  });

  it("integration secrets encrypted with the AUTH_SECRET fallback cannot be decrypted after rotation (fails closed: throws)", () => {
    vi.stubEnv("INTEGRATION_SECRETS_KEY", "");
    rotate(SECRET_A);
    const enc = encryptSecret("whsec_rotation_test");
    rotate(SECRET_B);
    expect(() => decryptSecret(enc)).toThrow();
  });

  it("with INTEGRATION_SECRETS_KEY set, rotating AUTH_SECRET does not affect integration secrets", () => {
    vi.stubEnv("INTEGRATION_SECRETS_KEY", "independent-integration-key-0123456789abcdef");
    rotate(SECRET_A);
    const enc = encryptSecret("whsec_rotation_test");
    rotate(SECRET_B);
    expect(decryptSecret(enc)).toBe("whsec_rotation_test");
  });

  it("guest order access keys: cached per process (no effect until restart), different after a restart", async () => {
    rotate(SECRET_A);
    vi.resetModules();
    const first = await import("@/server/services/guestOrdering");
    const keyA = first.guestOrderKey("order-rotation-1");
    rotate(SECRET_B);
    expect(first.guestOrderKey("order-rotation-1")).toBe(keyA); // same process: the derived key is cached
    vi.resetModules(); // a restart
    const restarted = await import("@/server/services/guestOrdering");
    expect(restarted.guestOrderKey("order-rotation-1")).not.toBe(keyA); // open guest order links stop working
  });
});
