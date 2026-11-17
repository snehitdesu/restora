/**
 * AUTH-06: account password hashing. New hashes are scrypt over the whole (NFKC-normalized) password; existing bcrypt
 * hashes keep verifying and are flagged for upgrade; nothing is truncated; malformed / hostile stored hashes never
 * verify; the sign-in check does the same work whatever the stored scheme (AUTH-08 timing).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import {
  DECOY_BCRYPT_HASH, DECOY_SCRYPT_HASH, hashPassword, needsRehash, passwordScheme, verifyPassword, verifyPasswordForSignIn,
} from "@/server/auth/password";
import { passwordProblems, PASSWORD_INPUT_MAX_CHARS, PASSWORD_MAX_BYTES } from "@/constants/password";
import { loginSchema } from "@/server/auth/login";

afterEach(() => vi.restoreAllMocks());

const utf8 = (s: string) => new TextEncoder().encode(s).length;

describe("hashPassword (current scheme)", () => {
  it("produces a versioned scrypt hash that verifies, never containing the password", async () => {
    const h = await hashPassword("Correct-Horse-9");
    expect(h).toMatch(/^\$scrypt\$v=1\$ln=15,r=8,p=3\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(h).not.toContain("Correct-Horse-9");
    expect(passwordScheme(h)).toBe("scrypt");
    expect(needsRehash(h)).toBe(false);
    expect(await verifyPassword("Correct-Horse-9", h)).toBe(true);
    expect(await verifyPassword("correct-horse-9", h)).toBe(false);
    expect(await verifyPassword("", h)).toBe(false);
  });

  it("salts every hash (same password, different hashes)", async () => {
    const [a, b] = await Promise.all([hashPassword("Same-Password-1"), hashPassword("Same-Password-1")]);
    expect(a).not.toBe(b);
  });

  it("hashes the WHOLE password: two passwords sharing their first 72+ bytes do not match (no bcrypt truncation)", async () => {
    const head = "A1-" + "x".repeat(100); // 103 bytes, already past bcrypt's 72
    expect(utf8(head)).toBeGreaterThan(72);
    const h = await hashPassword(`${head}-one`);
    expect(await verifyPassword(`${head}-one`, h)).toBe(true);
    expect(await verifyPassword(`${head}-two`, h)).toBe(false);
    expect(await verifyPassword(head, h)).toBe(false);
  });

  it("verifies a maximum-length multibyte password exactly", async () => {
    // Devanagari (3-byte) + Latin-1 (2-byte) characters; "Key" because the policy still asks for one A-Z letter.
    const pw = "Key-पासवर्ड-मज़बूत-" + "é".repeat(60) + "-1";
    expect(utf8(pw)).toBeGreaterThan(72);
    expect(utf8(pw)).toBeLessThanOrEqual(PASSWORD_MAX_BYTES);
    expect(passwordProblems(pw)).toEqual([]);
    const h = await hashPassword(pw);
    expect(await verifyPassword(pw, h)).toBe(true);
    expect(await verifyPassword(pw.slice(0, -1) + "2", h)).toBe(false);
  });

  it("normalizes Unicode (NFKC): a composed and a decomposed é are the same password", async () => {
    const composed = "Café-Secret-1";
    const decomposed = "Café-Secret-1";
    expect(composed).not.toBe(decomposed);
    const h = await hashPassword(composed);
    expect(await verifyPassword(decomposed, h)).toBe(true);
  });
});

describe("legacy bcrypt hashes (existing accounts)", () => {
  it("still verify, unchanged, and are flagged for upgrade", async () => {
    const legacy = await bcrypt.hash("Legacy-Pass-1", 10);
    expect(passwordScheme(legacy)).toBe("bcrypt");
    expect(await verifyPassword("Legacy-Pass-1", legacy)).toBe(true);
    expect(await verifyPassword("legacy-pass-1", legacy)).toBe(false);
    expect(needsRehash(legacy)).toBe(true);
  });

  it("a scrypt hash with weaker parameters than the current ones is flagged for upgrade", () => {
    expect(needsRehash(DECOY_SCRYPT_HASH.replace("ln=15", "ln=14"))).toBe(true);
    expect(needsRehash(DECOY_SCRYPT_HASH)).toBe(false);
  });
});

describe("stored hashes that must never verify", () => {
  it("empty, placeholder, unknown-format and tampered hashes", async () => {
    for (const h of [null, undefined, "", "!", "plaintext-password", "$argon2id$v=19$m=65536,t=3,p=4$abc$def", DECOY_SCRYPT_HASH + "$extra", DECOY_SCRYPT_HASH.replace(/\$[^$]+$/, "$short")]) {
      expect(await verifyPassword("anything", h as string), String(h)).toBe(false);
    }
  });

  it("hostile cost parameters are refused without being run (no memory blow-up from a bad row)", async () => {
    const hostile = DECOY_SCRYPT_HASH.replace("ln=15", "ln=30");
    expect(passwordScheme(hostile)).toBe("unknown");
    const started = Date.now();
    expect(await verifyPassword("x", hostile)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("verifyPasswordForSignIn (uniform work, AUTH-08)", () => {
  it("runs exactly one bcrypt computation for an unknown account, a legacy account and a current account", async () => {
    const legacy = await bcrypt.hash("Legacy-Pass-1", 10);
    const current = await hashPassword("Current-Pass-1");
    const spy = vi.spyOn(bcrypt, "compare");
    for (const [hash, pw, ok] of [[null, "x", false], [legacy, "Legacy-Pass-1", true], [legacy, "wrong", false], [current, "Current-Pass-1", true], [current, "wrong", false]] as const) {
      spy.mockClear();
      const res = await verifyPasswordForSignIn(pw, hash);
      expect(res.ok, `${hash?.slice(0, 8)} ${pw}`).toBe(ok);
      // The real bcrypt check or the decoy — never zero (a fast path) and never two.
      expect(spy, `${hash?.slice(0, 8)} ${pw}`).toHaveBeenCalledTimes(1);
      // Scrypt hashes are checked against the real hash; everything else against the decoy.
      const [, used] = spy.mock.calls[0];
      expect(used).toBe(hash && passwordScheme(hash) === "bcrypt" ? hash : DECOY_BCRYPT_HASH);
    }
  });

  it("reports a needed upgrade only on success against a legacy hash", async () => {
    const legacy = await bcrypt.hash("Legacy-Pass-1", 10);
    expect(await verifyPasswordForSignIn("Legacy-Pass-1", legacy)).toEqual({ ok: true, needsRehash: true });
    expect(await verifyPasswordForSignIn("wrong", legacy)).toEqual({ ok: false, needsRehash: false });
    const current = await hashPassword("Current-Pass-1");
    expect(await verifyPasswordForSignIn("Current-Pass-1", current)).toEqual({ ok: true, needsRehash: false });
  });

  it("the decoys are well-formed for their schemes and match no ordinary password", async () => {
    expect(passwordScheme(DECOY_BCRYPT_HASH)).toBe("bcrypt");
    expect(passwordScheme(DECOY_SCRYPT_HASH)).toBe("scrypt");
    for (const pw of ["", "password", "Password1!"]) expect(await verifyPassword(pw, DECOY_SCRYPT_HASH)).toBe(false);
  });
});

describe("password length limits", () => {
  it("the sign-in form accepts any password the policy allows, and refuses absurd input before hashing", () => {
    expect(PASSWORD_INPUT_MAX_CHARS).toBeGreaterThanOrEqual(PASSWORD_MAX_BYTES);
    expect(loginSchema.safeParse({ email: "a@b.test", password: "x".repeat(PASSWORD_MAX_BYTES) }).success).toBe(true);
    expect(loginSchema.safeParse({ email: "a@b.test", password: "x".repeat(PASSWORD_INPUT_MAX_CHARS + 1) }).success).toBe(false);
  });
});
