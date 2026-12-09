// Scan tracked files for things that look like real secrets, so one cannot be committed by accident.
//
//   npm run secrets:scan            # scan every tracked file; exit 1 if anything is found
//
// Patterns are deliberately specific (live payment keys, cloud keys, private keys, long provider tokens) to keep
// false alarms low. Known harmless fixtures are allow-listed below with the reason. Add a new fixture here only after
// checking it is fake.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PATTERNS = [
  { name: "Razorpay live key", re: /rzp_live_[A-Za-z0-9]{10,}/ },
  { name: "AWS access key id", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----\s*[A-Za-z0-9+/=\r\n]{40,}/ },
  { name: "Resend API key", re: /\bre_[A-Za-z0-9]{24,}\b/ },
  { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { name: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
];

// Fixtures that are documented as fake. Key: "file:matched text".
export const ALLOW = new Set([
  // AWS's published example key, used to test request signing
  "website/tests/website.test.ts:AKIAIOSFODNN7EXAMPLE",
  "tests/site/website.test.ts:AKIAIOSFODNN7EXAMPLE",
  // Obvious placeholders used in tests of key handling
  "tests/auth/email-relay.test.ts:re_placeholder0123456789abcd",
  "tests/domain/per-restaurant-payments.test.ts:rzp_live_APPWIDE999",
  "tests/domain/per-restaurant-payments.test.ts:rzp_live_RestaurantA1",
  "tests/domain/per-restaurant-payments.test.ts:rzp_live_RestaurantB2",
  "tests/integrations/razorpay.test.ts:rzp_live_APPWIDE999"
]);

// The scanner and its test hold the fake keys on purpose (the allow-list and the examples), so they are not scanned.
export const SKIP_FILES = new Set(["scripts/ops/secret-scan.mjs", "tests/ops/secret-scan.test.ts"]);

export function scanText(file, text) {
  const hits = [];
  for (const { name, re } of PATTERNS) {
    for (const m of text.matchAll(new RegExp(re.source, "g"))) {
      if (!ALLOW.has(`${file}:${m[0]}`)) hits.push({ file, name, sample: `${m[0].slice(0, 6)}…(${m[0].length} chars)` });
    }
  }
  return hits;
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString("utf8").split("\0").filter(Boolean);
  const hits = [];
  for (const f of files) {
    if (SKIP_FILES.has(f)) continue;
    if (/\.(png|jpe?g|gif|webp|ico|woff2?|ttf|pdf|zip|exe|dll|node|lock)$/i.test(f) || /package-lock\.json$/.test(f)) continue;
    let text;
    try { text = readFileSync(join(root, f), "utf8"); } catch { continue; }
    hits.push(...scanText(f, text));
  }
  if (hits.length) {
    console.error(`Possible secrets found (${hits.length}). The matched text is not printed in full.`);
    for (const h of hits) console.error(`  ${h.file}: ${h.name} ${h.sample}`);
    process.exit(1);
  }
  console.log(`No secrets found in ${files.length} tracked files.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
