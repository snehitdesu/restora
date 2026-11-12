#!/usr/bin/env node
// RESTORA support: authorize ONE Owner recovery request (docs/password-recovery.md).
//
//   node scripts/owner-recovery/authorize.mjs --key <owner-recovery-private.pem> --request <request code>
//        --email <owner email> [--hours 24] [--ticket <reference>] [--yes]
//
// Run this only after you have confirmed, out of band, that the person asking is the owner of that restaurant.
// The email is the one YOU verified from the customer record, not one read back to you by the caller: the
// authorization only works for the account with exactly that email.
//
// Prints the authorization code to give to the owner. It works for that one request, once, until it expires.
// Every authorization is appended to owner-recovery-ledger.jsonl next to the key (who, when, for which request;
// never the key or the code). The private key never leaves this computer: nothing here uses the network.
import { createPrivateKey, createPublicKey, createHash, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { base32Encode, groupCode, keyId, normalizeCode, rawPublicKey, signingMessage } from "./codec.mjs";

const MAX_HOURS = 72;

function fail(msg) {
  console.error(`authorize: ${msg}`);
  process.exit(1);
}

function option(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const args = process.argv.slice(2);
const keyFile = option(args, "--key");
const request = option(args, "--request");
const email = option(args, "--email")?.toLowerCase().trim();
const hours = Number(option(args, "--hours") ?? "24");
const ticket = option(args, "--ticket") ?? "";
if (!keyFile || !request || !email) fail("usage: --key <private.pem> --request <request code> --email <owner email> [--hours 24] [--ticket <reference>] [--yes]");
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) fail("that is not an email address");
if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS) fail(`--hours must be between 0 and ${MAX_HOURS}`);
const nonce = normalizeCode(request, 26);
if (!nonce) fail("that is not a complete request code (26 letters and digits, shown in groups of four). Ask the owner to read it again.");

let privateKey;
try {
  privateKey = createPrivateKey({ key: fs.readFileSync(keyFile), format: "pem", passphrase: process.env.RESTORA_RECOVERY_KEY_PASSPHRASE ?? "" });
} catch {
  fail("the private key could not be read (wrong file, or RESTORA_RECOVERY_KEY_PASSPHRASE is missing or wrong)");
}
if (privateKey.asymmetricKeyType !== "ed25519") fail("that key is not an Ed25519 key");
const id = keyId(rawPublicKey(createPublicKey(privateKey)));

const expiresAtSeconds = Math.floor(Date.now() / 1000 + hours * 3600);
const expiresAt = new Date(expiresAtSeconds * 1000);

console.error(`You are about to authorize a password reset for the OWNER account:`);
console.error(`  email:        ${email}`);
console.error(`  request code: ${groupCode(nonce)}`);
console.error(`  valid until:  ${expiresAt.toISOString()} (${hours} h)`);
console.error(`  signing key:  ${id}`);
if (!args.includes("--yes")) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  const answer = await rl.question("Have you verified that the person asking is this restaurant's owner? Type YES to sign: ");
  rl.close();
  if (answer.trim() !== "YES") fail("not confirmed. Nothing was signed.");
}

const signature = sign(null, signingMessage(nonce, email, expiresAtSeconds), privateKey);
const head = Buffer.alloc(4);
head.writeUInt32BE(expiresAtSeconds, 0);
const code = groupCode(base32Encode(Buffer.concat([head, signature])));

const ledger = path.join(path.dirname(path.resolve(keyFile)), "owner-recovery-ledger.jsonl");
fs.appendFileSync(ledger, `${JSON.stringify({
  at: new Date().toISOString(), email, request: groupCode(nonce), expiresAt: expiresAt.toISOString(), key: id, ticket,
  operator: os.userInfo().username, authorizationFingerprint: createHash("sha256").update(signature).digest("hex").slice(0, 16),
})}\n`);

console.error("");
console.error("Authorization code (give this to the owner; it works once):");
console.log(code);
