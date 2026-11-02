/**
 * Upload the recorded Windows installer to the website's private release bucket, then read it back and check it.
 *
 *   npx tsx website/scripts/upload-release.ts <path to RESTORA-Setup-<version>.exe>
 *
 * - Refuses any file whose size or SHA-256 differs from src/site/release-manifest.json (so a different build with the
 *   same name can never be uploaded).
 * - Bucket settings come from website/.env (written there by the hosting platform's API); they are never printed,
 *   and neither is any signed link. Only status codes, sizes and checksums are printed.
 * - Object key: releases/<version>/<file>, the key the website signs download links for.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { presignS3Url } from "../src/site/s3presign";

const site = path.resolve(__dirname, "..");
const fail = (m: string): never => {
  console.error(`upload-release: ${m}`);
  process.exit(1);
};

function readEnv(file: string): Record<string, string> {
  if (!fs.existsSync(file)) fail(`${path.relative(process.cwd(), file)} not found (bucket settings)`);
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

async function sha256OfStream(body: ReadableStream<Uint8Array>): Promise<{ sha256: string; bytes: number }> {
  const h = createHash("sha256");
  let bytes = 0;
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    h.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: h.digest("hex"), bytes };
}

async function main() {
  const file = process.argv[2];
  if (!file) fail("usage: npx tsx website/scripts/upload-release.ts <installer.exe>");
  const manifest = JSON.parse(fs.readFileSync(path.join(site, "src/site/release-manifest.json"), "utf8"));
  const want = manifest.windows.installer as { file: string; bytes: number; sha256: string };
  if (path.basename(file) !== want.file) fail(`file name ${path.basename(file)} is not the manifest's ${want.file}`);

  const local = await sha256OfStream(Readable.toWeb(fs.createReadStream(file)) as ReadableStream<Uint8Array>);
  console.log(`local file: ${local.bytes} bytes, sha256 ${local.sha256}`);
  if (local.bytes !== want.bytes || local.sha256 !== want.sha256) fail(`refused: not the recorded ${want.file} (manifest: ${want.bytes} bytes, sha256 ${want.sha256})`);

  const env = readEnv(path.join(site, ".env"));
  const bucket = env.BUCKET_NAME || env.S3_BUCKET;
  const creds = { endpoint: env.AWS_ENDPOINT_URL_S3, region: env.AWS_REGION || "auto", accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN || undefined };
  if (!bucket || !creds.endpoint || !creds.accessKeyId || !creds.secretAccessKey) fail("bucket settings incomplete in website/.env");
  const key = `releases/${manifest.version}/${want.file}`;
  console.log(`object: ${key}`);

  const head = await fetch(presignS3Url(creds, "HEAD", bucket, key, { expiresIn: 300 }), { method: "HEAD" });
  const existing = head.ok ? Number(head.headers.get("content-length")) : null;
  console.log(`existing object: ${head.status}${existing !== null ? `, ${existing} bytes` : ""}`);

  if (existing !== want.bytes) {
    const put = await fetch(presignS3Url(creds, "PUT", bucket, key, { expiresIn: 3600 }), {
      method: "PUT",
      headers: { "content-length": String(want.bytes), "content-type": "application/vnd.microsoft.portable-executable" },
      body: Readable.toWeb(fs.createReadStream(file)) as unknown as BodyInit,
      duplex: "half",
    } as RequestInit);
    console.log(`upload: HTTP ${put.status}`);
    if (!put.ok) fail(`upload refused: HTTP ${put.status} ${(await put.text()).slice(0, 300).replace(/X-Amz-[A-Za-z-]+=[^&"<\s]+/g, "X-Amz-…")}`);
  } else console.log("upload: skipped (an object of the recorded size is already there; checked below)");

  // Read back through a signed GET, exactly as a visitor's download is served, and check every byte.
  const get = await fetch(presignS3Url(creds, "GET", bucket, key, { expiresIn: 900, query: { "response-content-disposition": `attachment; filename="${want.file}"` } }));
  if (!get.ok || !get.body) fail(`read-back refused: HTTP ${get.status}`);
  const back = await sha256OfStream(get.body!);
  console.log(`read-back via signed GET: HTTP ${get.status}, ${back.bytes} bytes, sha256 ${back.sha256}`);
  if (back.bytes !== want.bytes || back.sha256 !== want.sha256) fail("read-back does not match the recorded installer");
  console.log(`OK: the bucket holds the recorded ${want.file} (sha256 ${want.sha256})`);
}

main().catch((e) => fail((e as Error).message.replace(/X-Amz-[A-Za-z-]+=[^&"<\s]+/g, "X-Amz-…")));
