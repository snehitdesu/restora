// Shared by keygen.mjs and authorize.mjs: the same encoding and signed message as
// src/server/auth/assistedRecovery.ts (tests/auth/assisted-recovery.test.ts proves the two agree).
// Plain Node, no dependencies: these tools run on the support computer, not on a server.
import { createHash } from "node:crypto";

export const SIGNING_CONTEXT = "restora-owner-recovery-v1";
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function base32Encode(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** What a person typed (any case, spaces, dashes, O for 0, I/L for 1) as canonical base32, or null. */
export function normalizeCode(input, chars) {
  const s = String(input).toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (s.length !== chars) return null;
  for (const ch of s) if (!ALPHABET.includes(ch)) return null;
  return s;
}

export const groupCode = (code) => code.match(/.{1,4}/g).join("-");

export function signingMessage(nonce, email, expiresAtSeconds) {
  return Buffer.from(`${SIGNING_CONTEXT}\n${nonce}\n${String(email).toLowerCase().trim()}\n${expiresAtSeconds}`, "utf8");
}

/** Raw 32-byte Ed25519 public key from a KeyObject. */
export function rawPublicKey(publicKey) {
  return publicKey.export({ format: "der", type: "spki" }).subarray(-32);
}

/** Short stable name for a key: the first 8 hex characters of SHA-256(raw public key). */
export function keyId(raw) {
  return createHash("sha256").update(raw).digest("hex").slice(0, 8);
}
