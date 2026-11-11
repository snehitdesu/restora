/**
 * AWS Signature Version 4 query-string signing for one S3 object (a presigned URL), with Node's own crypto: no SDK,
 * so the website keeps its "Next, React and Node built-ins only" rule. Server-side only: it needs the secret key.
 *
 * Path-style addressing (https://<endpoint>/<bucket>/<key>), which S3-compatible storage with a dotted bucket name
 * requires; pass bucket = null for a virtual-hosted endpoint (used by the AWS reference test vector). Only the `host`
 * header is signed and the payload is UNSIGNED-PAYLOAD, so a PUT may stream its body.
 */
import { createHash, createHmac } from "node:crypto";

export type S3Credentials = { endpoint: string; region: string; accessKeyId: string; secretAccessKey: string; sessionToken?: string };

/** RFC 3986 encoding, as SigV4 requires (encodeURIComponent leaves !'()* alone). */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data, "utf8").digest();

export function presignS3Url(
  c: S3Credentials,
  method: "GET" | "PUT" | "HEAD",
  bucket: string | null,
  key: string,
  opts: { expiresIn: number; now?: Date; query?: Record<string, string> },
): string {
  if (!(opts.expiresIn >= 1 && opts.expiresIn <= 604800)) throw new Error("expiresIn must be 1 to 604800 seconds");
  const endpoint = new URL(c.endpoint);
  const path = "/" + [...(bucket ? [bucket] : []), ...key.split("/")].map(enc).join("/");
  const amzDate = (opts.now ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${c.region}/s3/aws4_request`;
  const q: Record<string, string> = {
    ...(opts.query ?? {}),
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${c.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(Math.floor(opts.expiresIn)),
    "X-Amz-SignedHeaders": "host",
    ...(c.sessionToken ? { "X-Amz-Security-Token": c.sessionToken } : {}),
  };
  const query = Object.keys(q)
    .sort()
    .map((k) => `${enc(k)}=${enc(q[k])}`)
    .join("&");
  const canonicalRequest = [method, path, query, `host:${endpoint.host}`, "", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, day), c.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");
  return `${endpoint.protocol}//${endpoint.host}${path}?${query}&X-Amz-Signature=${signature}`;
}
