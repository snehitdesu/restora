/**
 * Durable export storage on an S3-compatible bucket (V6 increment 14; SEC-V6-06). No SDK and no new package: plain
 * `fetch` with AWS Signature Version 4 (header auth), path-style URLs (`<endpoint>/<bucket>/<key>`), which AWS S3,
 * Cloudflare R2, MinIO, Backblaze B2 and Wasabi all accept.
 *
 * Configuration (all required to enable; otherwise the local directory is used, which is NOT durable on a hosted
 * server whose disk is replaced on each deploy):
 *   EXPORT_STORAGE=s3, EXPORT_S3_ENDPOINT (https://…), EXPORT_S3_BUCKET, EXPORT_S3_REGION,
 *   EXPORT_S3_ACCESS_KEY_ID, EXPORT_S3_SECRET_ACCESS_KEY
 *
 * Security: the bucket stays private; files are only ever read back through the authorized download route (owner /
 * permission check, audit, expiry), never handed out as public URLs. Keys are "<orgId>/<jobId>.csv" (no PII). The
 * secret is never logged; error messages carry the HTTP status only.
 */
import { createHash, createHmac } from "node:crypto";
import type { ExportStorage } from "@/server/services/exportJobs";
import { ValidationError } from "@/server/db/scope";

const KEY_RE = /^[a-z0-9]+\/[a-z0-9]+\.csv$/i;
const sha256hex = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const hmac = (key: string | Buffer, s: string) => createHmac("sha256", key).update(s).digest();

/** RFC 3986 encoding as SigV4 requires (keeps unreserved characters; slashes in paths handled by the caller). */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export type SigV4Input = {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: string | Buffer;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** "YYYYMMDDTHHMMSSZ" */
  amzDate: string;
};

/** AWS Signature Version 4: returns the Authorization header value. `headers` must already hold host and x-amz-date. */
export function sigV4Authorization(i: SigV4Input): string {
  const date = i.amzDate.slice(0, 8);
  const lower = Object.entries(i.headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signedHeaders = lower.map(([k]) => k).join(";");
  const canonicalHeaders = lower.map(([k, v]) => `${k}:${v}\n`).join("");
  const query = [...i.url.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)]).sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&");
  const path = i.url.pathname.split("/").map((seg) => enc(decodeURIComponent(seg))).join("/") || "/";
  const payloadHash = i.headers["x-amz-content-sha256"] ?? sha256hex(i.body);
  const canonicalRequest = [i.method.toUpperCase(), path, query, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${date}/${i.region}/${i.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", i.amzDate, scope, sha256hex(canonicalRequest)].join("\n");
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${i.secretAccessKey}`, date), i.region), i.service), "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${i.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

export type S3Config = { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string };

export class S3ExportStorage implements ExportStorage {
  constructor(private readonly cfg: S3Config, private readonly fetchImpl: typeof fetch = fetch, private readonly clock: () => Date = () => new Date()) {
    if (!/^https?:\/\//.test(cfg.endpoint)) throw new Error("EXPORT_S3_ENDPOINT must be an http(s) URL");
  }

  private url(key: string) {
    if (typeof key !== "string" || !KEY_RE.test(key)) throw new ValidationError("Invalid export key");
    return new URL(`${this.cfg.endpoint.replace(/\/+$/, "")}/${enc(this.cfg.bucket)}/${key.split("/").map(enc).join("/")}`);
  }

  private async send(method: "PUT" | "GET" | "DELETE", key: string, body = ""): Promise<Response> {
    const url = this.url(key);
    const amzDate = this.clock().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const headers: Record<string, string> = { host: url.host, "x-amz-date": amzDate, "x-amz-content-sha256": sha256hex(body) };
    if (method === "PUT") headers["content-type"] = "text/csv; charset=utf-8";
    const authorization = sigV4Authorization({ method, url, headers, body, region: this.cfg.region, service: "s3", accessKeyId: this.cfg.accessKeyId, secretAccessKey: this.cfg.secretAccessKey, amzDate });
    const { host: _host, ...sendHeaders } = headers;
    return this.fetchImpl(url, { method, headers: { ...sendHeaders, authorization }, body: method === "PUT" ? body : undefined });
  }

  async put(key: string, content: string) {
    const r = await this.send("PUT", key, content);
    if (!r.ok) throw new Error(`Export storage write failed (HTTP ${r.status})`);
  }

  async get(key: string) {
    const r = await this.send("GET", key);
    if (!r.ok) throw new Error(`Export storage read failed (HTTP ${r.status})`);
    return r.text();
  }

  /** Idempotent: a missing object (404) is not an error. */
  async delete(key: string) {
    const r = await this.send("DELETE", key);
    if (!r.ok && r.status !== 404) throw new Error(`Export storage delete failed (HTTP ${r.status})`);
  }
}

/** The configured S3 storage, or null when export storage is local. Throws on a half-configured bucket (fail loudly). */
export function s3StorageFromEnv(env: NodeJS.ProcessEnv = process.env): S3ExportStorage | null {
  if ((env.EXPORT_STORAGE ?? "local").toLowerCase() !== "s3") return null;
  const need = ["EXPORT_S3_ENDPOINT", "EXPORT_S3_BUCKET", "EXPORT_S3_REGION", "EXPORT_S3_ACCESS_KEY_ID", "EXPORT_S3_SECRET_ACCESS_KEY"] as const;
  const missing = need.filter((k) => !env[k]?.trim());
  if (missing.length) throw new Error(`EXPORT_STORAGE=s3 needs ${missing.join(", ")}`);
  return new S3ExportStorage({ endpoint: env.EXPORT_S3_ENDPOINT!.trim(), bucket: env.EXPORT_S3_BUCKET!.trim(), region: env.EXPORT_S3_REGION!.trim(), accessKeyId: env.EXPORT_S3_ACCESS_KEY_ID!.trim(), secretAccessKey: env.EXPORT_S3_SECRET_ACCESS_KEY!.trim() });
}
