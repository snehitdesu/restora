/** One-time codes against the RFC test vectors, and the rules RESTORA adds (clock drift, no reuse, format). */
import { describe, it, expect } from "vitest";
import { base32Decode, base32Encode, hotp, newTotpSecret, otpauthUri, totpStep, verifyTotp } from "@/server/auth/totp";

const RFC_SECRET = Buffer.from("12345678901234567890", "ascii");

describe("RFC 4226 / 6238 vectors", () => {
  it("HOTP counters 0 to 9 (RFC 4226 appendix D)", () => {
    const want = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    want.forEach((code, i) => expect(hotp(RFC_SECRET, i)).toBe(code));
  });

  it("TOTP SHA1 at the RFC 6238 times (8 digits)", () => {
    const cases: Array<[number, string]> = [[59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"], [1234567890, "89005924"], [2000000000, "69279037"]];
    for (const [t, code] of cases) expect(hotp(RFC_SECRET, Math.floor(t / 30), 8)).toBe(code);
  });

  it("base32 round trip", () => {
    expect(base32Encode(RFC_SECRET)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode("gezd gnbv gy3t qojq gezd gnbv gy3t qojq").equals(RFC_SECRET)).toBe(true);
    const s = newTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s)).toHaveLength(20);
  });
});

describe("verifying a typed code", () => {
  const secret = base32Encode(RFC_SECRET);
  const at = new Date(59_000);
  const code = (d: Date) => hotp(RFC_SECRET, totpStep(d));

  it("accepts the current code, and one step either side for a phone clock that is a little off", () => {
    expect(verifyTotp(secret, code(at), at)).toBe(totpStep(at));
    expect(verifyTotp(secret, code(new Date(59_000 - 30_000)), at)).toBe(totpStep(at) - 1);
    expect(verifyTotp(secret, code(new Date(59_000 + 30_000)), at)).toBe(totpStep(at) + 1);
    expect(verifyTotp(secret, code(new Date(59_000 + 90_000)), at)).toBeNull();
  });

  it("accepts spaces, refuses anything that is not six digits", () => {
    const c = code(at);
    expect(verifyTotp(secret, `${c.slice(0, 3)} ${c.slice(3)}`, at)).not.toBeNull();
    for (const bad of ["", "12345", "1234567", "abcdef"]) expect(verifyTotp(secret, bad, at)).toBeNull();
  });

  it("a code already used (its step or an earlier one) is refused", () => {
    const step = totpStep(at);
    expect(verifyTotp(secret, code(at), at, step)).toBeNull();
    expect(verifyTotp(secret, code(at), at, step - 1)).toBe(step);
  });

  it("the QR link names RESTORA and the account", () => {
    expect(otpauthUri("ABC", "owner@cafe.in")).toBe("otpauth://totp/RESTORA%3Aowner%40cafe.in?secret=ABC&issuer=RESTORA&algorithm=SHA1&digits=6&period=30");
  });
});
