/**
 * V6 increment 14: durable export storage on an S3-compatible bucket (services/exportStorageS3.ts), without a network:
 *  - the SigV4 signer reproduces AWS's published example signature (IAM ListUsers, AKIDEXAMPLE, 20150830T123600Z);
 *  - against an in-memory S3 double: put / get / delete round-trip, every request is signed for the bucket's region,
 *    the payload hash matches the body, deleting a missing object is fine, other failures surface with the status only
 *    (never the secret), keys that could escape the prefix are refused;
 *  - configuration: local by default, S3 only when fully configured, a half-configured bucket fails loudly.
 */
import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import { S3ExportStorage, s3StorageFromEnv, sigV4Authorization } from "@/server/services/exportStorageS3";

describe("SigV4", () => {
  it("matches AWS's documented example signature", () => {
    const url = new URL("https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08");
    const auth = sigV4Authorization({
      method: "GET", url, body: "",
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8", host: "iam.amazonaws.com", "x-amz-date": "20150830T123600Z" },
      region: "us-east-1", service: "iam", accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", amzDate: "20150830T123600Z",
    });
    expect(auth).toBe("AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7");
  });
});

/** An in-memory bucket that answers like S3 and records every request. */
function fakeS3(opts: { failWith?: number } = {}) {
  const objects = new Map<string, string>();
  const seen: Array<{ method: string; path: string; auth: string; hash: string; bodyHash: string }> = [];
  const impl = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = init?.headers as Record<string, string>;
    const body = typeof init?.body === "string" ? init.body : "";
    seen.push({ method, path: url.pathname, auth: headers.authorization, hash: headers["x-amz-content-sha256"], bodyHash: createHash("sha256").update(body).digest("hex") });
    if (opts.failWith) return new Response("<Error/>", { status: opts.failWith });
    if (method === "PUT") { objects.set(url.pathname, body); return new Response("", { status: 200 }); }
    if (method === "GET") return objects.has(url.pathname) ? new Response(objects.get(url.pathname)!, { status: 200 }) : new Response("<NoSuchKey/>", { status: 404 });
    if (method === "DELETE") { const had = objects.delete(url.pathname); return new Response(null, { status: had ? 204 : 404 }); }
    return new Response("", { status: 405 });
  }) as typeof fetch;
  return { impl, objects, seen };
}
const cfg = { endpoint: "https://s3.ap-south-1.example.test", bucket: "restora-exports", region: "ap-south-1", accessKeyId: "AKIATEST", secretAccessKey: "super-secret-value" };
const clock = () => new Date("2026-11-14T08:00:00.000Z");

describe("S3ExportStorage against an S3 double", () => {
  it("put / get / delete round-trip; requests signed for the region; payload hash matches", async () => {
    const s3 = fakeS3();
    const st = new S3ExportStorage(cfg, s3.impl, clock);
    await st.put("org1/job1.csv", "date,total\n2026-11-13,1234.50\n");
    expect(await st.get("org1/job1.csv")).toBe("date,total\n2026-11-13,1234.50\n");
    await st.delete("org1/job1.csv");
    await st.delete("org1/job1.csv"); // idempotent
    await expect(st.get("org1/job1.csv")).rejects.toThrow(/HTTP 404/);
    expect(s3.seen.map((r) => [r.method, r.path])).toEqual([
      ["PUT", "/restora-exports/org1/job1.csv"], ["GET", "/restora-exports/org1/job1.csv"], ["DELETE", "/restora-exports/org1/job1.csv"], ["DELETE", "/restora-exports/org1/job1.csv"], ["GET", "/restora-exports/org1/job1.csv"],
    ]);
    for (const r of s3.seen) {
      expect(r.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIATEST\/20261114\/ap-south-1\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]*host[a-z0-9;-]*x-amz-date, Signature=[0-9a-f]{64}$/);
      expect(r.hash).toBe(r.bodyHash);
    }
  });

  it("failures carry the status only, never the secret; unsafe keys are refused before any request", async () => {
    const s3 = fakeS3({ failWith: 403 });
    const st = new S3ExportStorage(cfg, s3.impl, clock);
    const e = await st.put("org1/job2.csv", "x").catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).toBe("Export storage write failed (HTTP 403)");
    expect((e as Error).message).not.toContain("super-secret");
    const before = s3.seen.length;
    for (const k of ["../etc/passwd", "org1/../../x.csv", "org1/job.txt", "a/b/c.csv"]) await expect(st.get(k)).rejects.toThrow(/Invalid export key/);
    expect(s3.seen.length).toBe(before);
  });
});

describe("configuration", () => {
  it("local unless EXPORT_STORAGE=s3; a half-configured bucket fails loudly", () => {
    expect(s3StorageFromEnv({} as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(s3StorageFromEnv({ EXPORT_STORAGE: "local" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(() => s3StorageFromEnv({ EXPORT_STORAGE: "s3", EXPORT_S3_BUCKET: "b" } as unknown as NodeJS.ProcessEnv)).toThrow(/EXPORT_S3_ENDPOINT/);
    const full = { EXPORT_STORAGE: "S3", EXPORT_S3_ENDPOINT: "https://x.test", EXPORT_S3_BUCKET: "b", EXPORT_S3_REGION: "auto", EXPORT_S3_ACCESS_KEY_ID: "k", EXPORT_S3_SECRET_ACCESS_KEY: "s" } as unknown as NodeJS.ProcessEnv;
    expect(s3StorageFromEnv(full)).toBeInstanceOf(S3ExportStorage);
  });
});
