#!/usr/bin/env node
// Create the RESTORA support key pair for support-authorized Owner recovery (docs/password-recovery.md).
//
//   node scripts/owner-recovery/keygen.mjs --out <folder outside the repository>
//
// Writes <folder>/owner-recovery-private.pem (the signing key: keep it offline, never commit, upload or ship it)
// and <folder>/owner-recovery-public.json ({ id, publicKey }: this goes into src/server/auth/ownerRecoveryKey.ts).
// With RESTORA_RECOVERY_KEY_PASSPHRASE set, the private key file is encrypted with that passphrase (recommended).
// Refuses to overwrite an existing key and refuses a folder inside a git checkout.
import { generateKeyPairSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { keyId, rawPublicKey } from "./codec.mjs";

function fail(msg) {
  console.error(`keygen: ${msg}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
if (outAt < 0 || !args[outAt + 1]) fail("usage: node scripts/owner-recovery/keygen.mjs --out <folder outside the repository>");
const out = path.resolve(args[outAt + 1]);
fs.mkdirSync(out, { recursive: true });

let insideGit = false;
try {
  insideGit = execFileSync("git", ["-C", out, "rev-parse", "--is-inside-work-tree"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() === "true";
} catch {
  insideGit = false;
}
if (insideGit) fail(`${out} is inside a git checkout. The private key must never be near a repository: choose another folder.`);

const privateFile = path.join(out, "owner-recovery-private.pem");
const publicFile = path.join(out, "owner-recovery-public.json");
if (fs.existsSync(privateFile) || fs.existsSync(publicFile)) fail(`a key already exists in ${out}. Nothing was changed.`);

const passphrase = process.env.RESTORA_RECOVERY_KEY_PASSPHRASE;
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pem = privateKey.export(passphrase ? { format: "pem", type: "pkcs8", cipher: "aes-256-cbc", passphrase } : { format: "pem", type: "pkcs8" });
const raw = rawPublicKey(publicKey);
const pub = { id: keyId(raw), publicKey: raw.toString("base64") };

fs.writeFileSync(privateFile, pem, { mode: 0o600, flag: "wx" });
fs.writeFileSync(publicFile, `${JSON.stringify(pub, null, 2)}\n`, { flag: "wx" });

console.log(`Private key: ${privateFile}${passphrase ? " (encrypted with the passphrase)" : " (NOT encrypted: protect the folder, or re-create it with RESTORA_RECOVERY_KEY_PASSPHRASE set)"}`);
console.log(`Public key:  ${publicFile}`);
console.log("");
console.log("Add this entry to OWNER_RECOVERY_PUBLIC_KEYS in src/server/auth/ownerRecoveryKey.ts:");
console.log(`  { id: "${pub.id}", publicKey: "${pub.publicKey}" },`);
