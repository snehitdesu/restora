/**
 * Error tracking (must-do; owner approved Sentry's free plan, 2026-11-30). Every error the server logs is also sent to
 * Sentry, so we see a crash before staff report it.
 *
 * No SDK: one event per error is posted to Sentry's ingestion endpoint (envelope API), built from the logger's record,
 * which is already redacted (secrets removed, guest e-mails and phone numbers masked: observability/log.ts). The user id
 * and request bodies are never sent. At most MAX_PER_MINUTE events a minute, and the same message only once a minute.
 * Off without SENTRY_DSN, and always off in RESTORA Desktop (a restaurant's own computer, often offline).
 */
import { randomBytes } from "node:crypto";

export const MAX_PER_MINUTE = 30;

export type SentryTarget = { endpoint: string; key: string; dsn: string };

/** Sentry's DSN (https://<key>@<host>/<projectId>) to its ingestion endpoint, or null when it is not a valid DSN. */
export function parseDsn(dsn: string | undefined | null): SentryTarget | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn.trim());
    const project = u.pathname.replace(/^\/+|\/+$/g, "");
    if (u.protocol !== "https:" || !u.username || !/^\d+$/.test(project)) return null;
    return { endpoint: `https://${u.host}/api/${project}/envelope/`, key: u.username, dsn: dsn.trim() };
  } catch {
    return null;
  }
}

type Frame = { function?: string; filename?: string; lineno?: number; colno?: number };

/** Stack lines ("at fn (file:line:col)") to Sentry frames, innermost last as Sentry expects. */
export function stackFrames(stack: string | undefined): Frame[] {
  if (!stack) return [];
  const frames: Frame[] = [];
  for (const line of stack.split("\n").slice(1, 40)) {
    const m = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (m) frames.push({ function: m[1] ?? "?", filename: m[2], lineno: Number(m[3]), colno: Number(m[4]) });
  }
  return frames.reverse();
}

/** The Sentry event for one logged error record (already redacted by the logger). */
export function toSentryEvent(rec: Record<string, unknown>, env: { environment: string; release?: string }) {
  const { ts, level, msg, requestId, userId, error, event, ...extra } = rec;
  void ts; void userId;
  const err = error && typeof error === "object" ? (error as { name?: string; message?: string; stack?: string }) : null;
  return {
    event_id: randomBytes(16).toString("hex"),
    timestamp: Date.now() / 1000,
    platform: "node",
    level: level === "fatal" ? "fatal" : "error",
    logger: "restora",
    environment: env.environment,
    ...(env.release ? { release: env.release } : {}),
    message: { formatted: String(msg ?? "error") },
    tags: { ...(event ? { event: String(event) } : {}), ...(requestId ? { request_id: String(requestId) } : {}) },
    ...(err ? { exception: { values: [{ type: err.name ?? "Error", value: String(err.message ?? msg ?? ""), stacktrace: { frames: stackFrames(err.stack) } }] } } : {}),
    extra,
  };
}

export function createReporter(target: SentryTarget, opts: { environment: string; release?: string; fetchImpl?: typeof fetch; now?: () => number } = { environment: "production" }) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  let windowStart = 0;
  let sent = 0;
  const lastSeen = new Map<string, number>();
  return function report(rec: Record<string, unknown>): boolean {
    const t = now();
    if (t - windowStart >= 60_000) { windowStart = t; sent = 0; }
    const key = `${rec.event ?? ""}|${rec.msg ?? ""}`;
    if ((lastSeen.get(key) ?? -Infinity) > t - 60_000 || sent >= MAX_PER_MINUTE) return false;
    lastSeen.set(key, t);
    if (lastSeen.size > 500) lastSeen.clear();
    sent++;
    const ev = toSentryEvent(rec, opts);
    const body = `${JSON.stringify({ event_id: ev.event_id, dsn: target.dsn, sent_at: new Date(t).toISOString() })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(ev)}\n`;
    void fetchImpl(target.endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${target.key}, sentry_client=restora/1.0` },
      body,
      signal: AbortSignal.timeout(5_000),
    }).catch(() => undefined); // never let reporting break the request that failed
    return true;
  };
}

/** The reporter for this server process, or null (no DSN, not production, or RESTORA Desktop). */
export function reporterFromEnv(env: NodeJS.ProcessEnv = process.env) {
  if (env.AHAROS_DESKTOP === "1" || env.NODE_ENV !== "production") return null;
  const target = parseDsn(env.SENTRY_DSN);
  return target ? createReporter(target, { environment: env.SENTRY_ENVIRONMENT || "production", release: env.RESTORA_RELEASE || undefined }) : null;
}
