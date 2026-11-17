/**
 * AUTH-06 rollback compatibility (release finding D4), measured against the REAL password code of the build a rollback
 * returns to (tests/auth/fixtures/password-rc6.ts, a verbatim copy of the pre-AUTH-06 module).
 *
 * What these tests establish — and what they do not:
 *  - An older build REFUSES a scrypt hash cleanly: bcryptjs answers `false` for a non-bcrypt hash (no exception, no
 *    500, no write). A rolled-back server therefore answers the generic 401 to every account the new build re-hashed
 *    or set; it does not crash and does not touch the row.
 *  - Roll-forward is safe: every hash an older build writes (bootstrap, reset, recovery) verifies in this build and is
 *    upgraded at the next sign-in.
 *  - The recovery paths an older build offers do not depend on the password scheme: reset / setup links and recovery
 *    codes are SHA-256 at rest, and those modules are byte-identical in both builds. So an account locked out by a
 *    rollback can be recovered on the older build without database surgery.
 *  - They do NOT make rollback safe: the lockout itself is real (see the D4 report for the required mitigation).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { prisma } from "@/server/db/client";
import { hashPassword, needsRehash, passwordScheme, verifyPassword } from "@/server/auth/password";
import { loginWithPassword, SignInFailedError } from "@/server/auth/login";
import { hashToken } from "@/server/auth/session";
import { hashRecoveryCode } from "@/server/auth/recoveryCodes";
import * as rc6 from "./fixtures/password-rc6";

const RUN = Date.now().toString(36);
const PASSWORD = "Rollback#Check42";
let orgId: string;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Rollback Org ${RUN}` } })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

const mkUser = async (tag: string, passwordHash: string) =>
  (await prisma.user.create({ data: { organizationId: orgId, email: `${tag}-${RUN}@rollback.test`, name: tag, passwordHash } })).id;
const storedHash = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).passwordHash;

describe("an older (rc.6) build reading hashes the current build writes", () => {
  it("refuses a scrypt hash with `false` — no exception — so a rolled-back server answers 401, not 500", async () => {
    const current = await hashPassword(PASSWORD);
    expect(passwordScheme(current)).toBe("scrypt");
    await expect(rc6.verifyPassword(PASSWORD, current)).resolves.toBe(false);
    await expect(rc6.verifyPassword("anything-else", current)).resolves.toBe(false);
  });

  it("D4 reproduced: an account upgraded at sign-in on the new build can no longer sign in on the old one", async () => {
    const id = await mkUser("upgraded", await rc6.hashPassword(PASSWORD)); // an account from before AUTH-06
    const before = await storedHash(id);
    expect(await rc6.verifyPassword(PASSWORD, before)).toBe(true); // old build: fine

    await loginWithPassword(prisma, { email: `upgraded-${RUN}@rollback.test`, password: PASSWORD }); // new build: sign-in upgrades
    const after = await storedHash(id);
    expect(passwordScheme(after)).toBe("scrypt");

    expect(await verifyPassword(PASSWORD, after)).toBe(true); // new build: still fine
    expect(await rc6.verifyPassword(PASSWORD, after)).toBe(false); // rolled back: locked out (clean refusal)
  });

  it("a failed sign-in on the new build never upgrades (only a verified password is re-hashed)", async () => {
    const id = await mkUser("not-upgraded", await rc6.hashPassword(PASSWORD));
    const before = await storedHash(id);
    await expect(loginWithPassword(prisma, { email: `not-upgraded-${RUN}@rollback.test`, password: "Wrong#Guess-1" })).rejects.toBeInstanceOf(SignInFailedError);
    expect(await storedHash(id)).toBe(before);
    expect(await rc6.verifyPassword(PASSWORD, before)).toBe(true);
  });
});

describe("roll-forward: hashes an older build writes keep working in this build", () => {
  it("an rc.6 bcrypt hash (bootstrap / reset / recovery on the old build) verifies here and is marked for upgrade", async () => {
    const legacy = await rc6.hashPassword(PASSWORD);
    expect(passwordScheme(legacy)).toBe("bcrypt");
    expect(await verifyPassword(PASSWORD, legacy)).toBe(true);
    expect(await verifyPassword("Wrong#Guess-1", legacy)).toBe(false);
    expect(needsRehash(legacy)).toBe(true);
  });

  it("an account recovered on the old build after a rollback signs in again after roll-forward", async () => {
    const id = await mkUser("recovered", await hashPassword(PASSWORD)); // set on the new build (scrypt)
    // Rollback: the old build's reset / recovery path writes rc.6's hash of a new password.
    const RESET = "Recovered#Pass77";
    await prisma.user.update({ where: { id }, data: { passwordHash: await rc6.hashPassword(RESET) } });
    expect(await rc6.verifyPassword(RESET, await storedHash(id))).toBe(true);
    // Roll-forward: the new build accepts it and upgrades it again.
    await loginWithPassword(prisma, { email: `recovered-${RUN}@rollback.test`, password: RESET });
    expect(passwordScheme(await storedHash(id))).toBe("scrypt");
  });
});

describe("recovery credentials do not depend on the password scheme", () => {
  it("reset / setup links and recovery codes are SHA-256 at rest — the same digest in either build", () => {
    // These are the functions both builds call (session.ts / recoveryCodes.ts are unchanged by AUTH-03..08).
    const raw = "a".repeat(43);
    expect(hashToken(raw)).toBe(createHash("sha256").update(raw).digest("hex"));
    expect(hashRecoveryCode("user-1", "ABCD2345EFGH")).toBe(createHash("sha256").update("restora-recovery-v1:user-1:ABCD2345EFGH").digest("hex"));
  });
});

describe("password length across versions", () => {
  it("a passphrase longer than 72 bytes (allowed since AUTH-06) is not representable on the old build", async () => {
    const long = `Long#${"passphrase-".repeat(8)}9`; // 94 bytes
    const current = await hashPassword(long);
    expect(await verifyPassword(long, current)).toBe(true);
    // The old build cannot verify it (scheme) and, after a rollback reset, its policy caps a new password at 72 bytes;
    // bcrypt itself would silently use only the first 72 bytes.
    expect(await rc6.verifyPassword(long, current)).toBe(false);
    const truncated = await rc6.hashPassword(long);
    expect(await rc6.verifyPassword(long.slice(0, 72) + "-anything-after-byte-72", truncated)).toBe(true);
  });
});
