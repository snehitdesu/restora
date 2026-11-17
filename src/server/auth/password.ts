/**
 * Account password hashing (AUTH-06). Every password that is set (bootstrap, staff creation, reset link, recovery code,
 * assisted recovery, password change) is hashed by hashPassword, and every password that is checked (sign-in, step-up
 * confirmation, password change, PIN setup) goes through verifyPassword / verifyPasswordForSignIn. Nothing else in the
 * codebase hashes or compares account passwords.
 *
 * Current scheme — scrypt (Node's built-in crypto, no extra dependency; also in Electron's runtime):
 *   $scrypt$v=1$ln=15,r=8,p=3$<salt b64>$<key b64>
 *   N = 2^15, r = 8, p = 3 (32 MiB per hash) — one of OWASP's equivalent scrypt configurations, chosen over the
 *   128 MiB N = 2^17 variant because the desktop edition runs on small shop PCs. 16-byte random salt, 32-byte key,
 *   timing-safe comparison. The parameters live in the hash, so they can be raised later without breaking old hashes.
 *   The input is the whole password (no 72-byte truncation, unlike bcrypt) after Unicode NFKC normalization (NIST
 *   SP 800-63B), so the same password typed through different keyboards / input methods verifies.
 *
 * Legacy scheme — bcrypt ($2a$ / $2b$ / $2y$, cost 10, bcryptjs): still verified exactly as before (bcrypt's own
 *   72-byte behaviour, raw input), so every existing account keeps signing in. A successful sign-in against a legacy
 *   (or weaker-parameter) hash re-hashes the password with the current scheme (needsRehash; server/auth/login.ts).
 *
 * Anything else (empty, placeholder, unknown prefix) never verifies.
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";
import bcrypt from "bcryptjs";

const SCRYPT_PREFIX = "$scrypt$v=1$";
const CURRENT = { ln: 15, r: 8, p: 3 } as const;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
/** Upper bounds accepted from a stored hash (a corrupted / hostile row must not make one sign-in allocate gigabytes). */
const MAX_LN = 20;
const MAX_R = 16;
const MAX_P = 16;

/**
 * Decoys for the sign-in path: a bcrypt hash at the legacy cost and a scrypt hash at the current parameters, each of a
 * random value nobody knows (generated once, the plaintext discarded). verifyPasswordForSignIn always runs one check
 * of EACH scheme, so an unknown account, an account still on a legacy bcrypt hash and an account on scrypt all cost
 * the same work (AUTH-08: the cost change must not become an account-existence timing signal).
 */
export const DECOY_BCRYPT_HASH = "$2a$10$YBd5Bj/nMWBkx6MYoOJi2e4baZLzex5ZEwOVslUAbO6pWVVnnB3wm";
export const DECOY_SCRYPT_HASH = "$scrypt$v=1$ln=15,r=8,p=3$jwWOaRV/ejg3M0HwD2/TJQ$sl4Vq2jgvN5tl1m09wVMMpUuPAsbOpyTuvOKiSChwdY";

export type PasswordScheme = "scrypt" | "bcrypt" | "unknown";

type ScryptParams = { ln: number; r: number; p: number; salt: Buffer; key: Buffer };

function scryptAsync(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => scryptCb(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))));
}

function scryptOptions(ln: number, r: number, p: number): ScryptOptions {
  const N = 2 ** ln;
  // Node's default maxmem (32 MiB) is exactly what N=2^15, r=8 needs, so it would refuse; allow twice the requirement.
  return { N, r, p, maxmem: 2 * 128 * N * r + 128 * r * p };
}

const b64 = (b: Buffer) => b.toString("base64").replace(/=+$/, "");

/** The NFKC form hashed by the scrypt scheme. */
function normalize(plain: string): string {
  return plain.normalize("NFKC");
}

function parseScrypt(hash: string): ScryptParams | null {
  if (!hash.startsWith(SCRYPT_PREFIX)) return null;
  const [params, salt64, key64, ...rest] = hash.slice(SCRYPT_PREFIX.length).split("$");
  if (rest.length || !params || !salt64 || !key64) return null;
  const m = /^ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})$/.exec(params);
  if (!m) return null;
  const [ln, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (ln < 10 || ln > MAX_LN || r < 1 || r > MAX_R || p < 1 || p > MAX_P) return null;
  const salt = Buffer.from(salt64, "base64");
  const key = Buffer.from(key64, "base64");
  if (salt.length < 16 || key.length !== KEY_BYTES) return null;
  return { ln, r, p, salt, key };
}

export function passwordScheme(hash: string | null | undefined): PasswordScheme {
  if (!hash) return "unknown";
  if (parseScrypt(hash)) return "scrypt";
  if (/^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/.test(hash)) return "bcrypt";
  return "unknown";
}

/** Hash a new password with the current scheme. Never truncates: the policy (constants/password.ts) bounds the length. */
export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await scryptAsync(normalize(plain), salt, KEY_BYTES, scryptOptions(CURRENT.ln, CURRENT.r, CURRENT.p));
  return `${SCRYPT_PREFIX}ln=${CURRENT.ln},r=${CURRENT.r},p=${CURRENT.p}$${b64(salt)}$${b64(key)}`;
}

async function verifyScrypt(plain: string, s: ScryptParams): Promise<boolean> {
  const key = await scryptAsync(normalize(plain), s.salt, s.key.length, scryptOptions(s.ln, s.r, s.p));
  return timingSafeEqual(key, s.key);
}

/** Does `plain` match the stored `hash` (current or legacy scheme)? Constant-time comparison in both schemes. */
export async function verifyPassword(plain: string, hash: string | null | undefined): Promise<boolean> {
  if (!hash) return false;
  const s = parseScrypt(hash);
  if (s) return verifyScrypt(plain, s);
  if (passwordScheme(hash) === "bcrypt") return bcrypt.compare(plain, hash);
  return false;
}

/** True when a hash that just verified should be replaced by a current-scheme hash (legacy bcrypt or older scrypt parameters). */
export function needsRehash(hash: string): boolean {
  const s = parseScrypt(hash);
  if (!s) return true;
  return s.ln < CURRENT.ln || s.r < CURRENT.r || s.p < CURRENT.p || s.salt.length < SALT_BYTES;
}

/**
 * The sign-in check: verify against the account's hash (or none, for an unknown account), always running one scrypt
 * and one bcrypt computation whatever the stored scheme, so the response time does not tell an unknown account from
 * a known one, nor a not-yet-upgraded account from an upgraded one.
 */
export async function verifyPasswordForSignIn(plain: string, hash: string | null | undefined): Promise<{ ok: boolean; needsRehash: boolean }> {
  const scheme = passwordScheme(hash);
  const real = scheme === "unknown" ? Promise.resolve(false) : verifyPassword(plain, hash);
  const decoys = [scheme === "scrypt" ? null : verifyPassword(plain, DECOY_SCRYPT_HASH), scheme === "bcrypt" ? null : bcrypt.compare(plain, DECOY_BCRYPT_HASH)];
  const [ok] = await Promise.all([real, ...decoys]);
  return { ok: ok === true, needsRehash: ok === true && needsRehash(hash as string) };
}
