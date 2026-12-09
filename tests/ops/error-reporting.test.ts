/** Must-do (DevOps): errors go to Sentry, redacted, rate-limited, and never from desktop or without a DSN. */
import { describe, it, expect } from "vitest";
import { createReporter, parseDsn, reporterFromEnv, stackFrames, toSentryEvent, MAX_PER_MINUTE } from "@/server/observability/errorReporting";
import { log, setErrorReporter } from "@/server/observability/log";

const DSN = "https://abc123@o4510000000000000.ingest.de.sentry.io/4510000000000001";

describe("error reporting", () => {
  it("reads the DSN; refuses anything that is not one", () => {
    expect(parseDsn(DSN)).toEqual({ endpoint: "https://o4510000000000000.ingest.de.sentry.io/api/4510000000000001/envelope/", key: "abc123", dsn: DSN });
    for (const bad of [undefined, "", "not a url", "http://abc@host/1", "https://host/1", "https://abc@host/x"]) expect(parseDsn(bad as string)).toBeNull();
  });

  it("is off in development, in RESTORA Desktop, and without a DSN", () => {
    expect(reporterFromEnv({ NODE_ENV: "production", SENTRY_DSN: DSN } as NodeJS.ProcessEnv)).toBeTypeOf("function");
    expect(reporterFromEnv({ NODE_ENV: "development", SENTRY_DSN: DSN } as NodeJS.ProcessEnv)).toBeNull();
    expect(reporterFromEnv({ NODE_ENV: "production", SENTRY_DSN: DSN, AHAROS_DESKTOP: "1" } as NodeJS.ProcessEnv)).toBeNull();
    expect(reporterFromEnv({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBeNull();
  });

  it("sends the logger's redacted record, never the user id, with the stack as frames", () => {
    const ev = toSentryEvent({ ts: "x", level: "error", msg: "boom", requestId: "r1", userId: "u-secret", event: "api_error", error: { name: "TypeError", message: "x is undefined", stack: "TypeError: x\n    at handler (/app/src/a.ts:10:5)\n    at run (/app/src/b.ts:3:1)" }, phone: "98******10" }, { environment: "production" });
    expect(JSON.stringify(ev)).not.toContain("u-secret");
    expect(ev).toMatchObject({ level: "error", tags: { event: "api_error", request_id: "r1" }, extra: { phone: "98******10" } });
    expect(ev.exception!.values[0]).toMatchObject({ type: "TypeError", value: "x is undefined" });
    expect(stackFrames("E\n    at handler (/app/src/a.ts:10:5)\n    at run (/app/src/b.ts:3:1)").map((f) => f.function)).toEqual(["run", "handler"]);
  });

  it("posts an envelope; repeats within a minute and floods are dropped", async () => {
    const posts: Array<{ url: string; init: RequestInit }> = [];
    let t = 0;
    const report = createReporter(parseDsn(DSN)!, { environment: "production", now: () => t, fetchImpl: (async (url: string, init: RequestInit) => { posts.push({ url, init }); return new Response(null, { status: 200 }); }) as never });
    expect(report({ level: "error", msg: "a", event: "e1" })).toBe(true);
    expect(report({ level: "error", msg: "a", event: "e1" })).toBe(false);
    for (let i = 0; i < MAX_PER_MINUTE + 5; i++) report({ level: "error", msg: `m${i}` });
    expect(posts).toHaveLength(MAX_PER_MINUTE);
    t = 61_000;
    expect(report({ level: "error", msg: "a", event: "e1" })).toBe(true);
    expect(posts[0].url).toContain("/envelope/");
    expect(String((posts[0].init.headers as Record<string, string>)["x-sentry-auth"])).toContain("sentry_key=abc123");
    expect(String(posts[0].init.body).split("\n")[1]).toBe('{"type":"event"}');
  });

  it("the logger hands errors (not warnings) to the reporter", () => {
    const seen: string[] = [];
    setErrorReporter((rec) => seen.push(String(rec.msg)));
    try {
      log.warn("just a warning");
      log.error("a real error", { event: "x" });
    } finally {
      setErrorReporter(null);
    }
    expect(seen).toEqual(["a real error"]);
  });
});
