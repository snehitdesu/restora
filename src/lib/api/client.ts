/**
 * Browser API client for the /api/* route handlers.
 *
 * - Same-origin fetch with the session cookie; JSON envelope { ok, data } / { ok:false, error }.
 * - Every failure becomes an ApiError with a status the UI can branch on:
 *   0 network, 401 unauthenticated, 403 forbidden, 404, 409 conflict,
 *   422 validation (with field details), 429 rate limited, 5xx server.
 * - Optional Idempotency-Key header for replay-safe mutations.
 * No business logic lives here.
 */
import { PERMISSION_LABELS } from "@/server/auth/permissionInfo";
export type ApiErrorKind = "network" | "unauthorized" | "forbidden" | "not_found" | "conflict" | "validation" | "rate_limited" | "server" | "unknown";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly retryAfterSeconds?: number;
  constructor(status: number, code: string, message: string, details?: unknown, retryAfterSeconds?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
  get kind(): ApiErrorKind {
    const s = this.status;
    if (s === 0) return "network";
    if (s === 401) return "unauthorized";
    if (s === 403) return "forbidden";
    if (s === 404) return "not_found";
    if (s === 409) return "conflict";
    if (s === 422 || s === 400) return "validation";
    if (s === 429) return "rate_limited";
    if (s >= 500) return "server";
    return "unknown";
  }
}

export type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Client-side deadline; a hung request surfaces as a retryable network error. */
  timeoutMs?: number;
  /** Extra request headers (e.g. the guest order access key). */
  headers?: Record<string, string>;
};

export const DEFAULT_TIMEOUT_MS = 20_000;

export function buildUrl(path: string, query?: RequestOptions["query"]): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

// ---------------- step-up re-authentication ----------------

/** Outcome of asking the operator to confirm their password for one scope. */
export type ReauthOutcome = "granted" | "cancelled" | "session_ended";
export type ReauthPrompt = (request: { scope: string; message: string }) => Promise<ReauthOutcome>;

let reauthPrompt: ReauthPrompt | null = null;
const pendingPrompts = new Map<string, Promise<ReauthOutcome>>();

/**
 * Install the UI that asks for the password (ReauthProvider). Returns an
 * uninstaller. Without a prompt, a ReauthRequiredError simply propagates.
 */
export function setReauthPrompt(prompt: ReauthPrompt | null): () => void {
  reauthPrompt = prompt;
  return () => {
    if (reauthPrompt === prompt) reauthPrompt = null;
  };
}

export function reauthScopeOf(e: unknown): string | null {
  if (!(e instanceof ApiError) || e.status !== 403 || e.code !== "ReauthRequiredError") return null;
  const scope = (e.details as { scope?: unknown } | undefined)?.scope;
  return typeof scope === "string" ? scope : null;
}

/** Concurrent requests needing the same scope share ONE dialog. */
function promptFor(scope: string, message: string): Promise<ReauthOutcome> {
  const prompt = reauthPrompt;
  if (!prompt) return Promise.resolve("cancelled");
  let p = pendingPrompts.get(scope);
  if (!p) {
    p = prompt({ scope, message }).finally(() => pendingPrompts.delete(scope));
    pendingPrompts.set(scope, p);
  }
  return p;
}

export const REAUTH_CANCELLED_MESSAGE = "Password confirmation was cancelled — nothing was changed.";

/**
 * JSON request to an /api/* route. If the server answers ReauthRequiredError
 * (the step-up gate runs BEFORE the action, so nothing happened), the operator
 * is asked for their password; on a server-issued grant the SAME request
 * (same body, same Idempotency-Key) is retried exactly once. The client never
 * claims re-authentication itself — the retry only succeeds if the server now
 * holds a fresh grant on this session. A second failure is returned as-is.
 */
export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  try {
    return await request<T>(path, opts);
  } catch (e) {
    const scope = reauthScopeOf(e);
    if (!scope || !reauthPrompt) throw e;
    const outcome = await promptFor(scope, (e as ApiError).message);
    if (outcome === "session_ended") throw new ApiError(401, "UnauthorizedError", "Your session has ended. Please sign in again.");
    if (outcome !== "granted") throw new ApiError(403, "ReauthCancelled", REAUTH_CANCELLED_MESSAGE, { scope });
    return request<T>(path, opts);
  }
}

/**
 * Automatic retries of HTTP 503 (a transaction conflict that outlived the
 * server's own retries, or an instance draining for a restart). Only for
 * requests that are safe to repeat: reads, and writes carrying an
 * Idempotency-Key (the server returns the original result instead of acting
 * twice). Bounded, honouring Retry-After (capped at 3 s), with jitter.
 */
const MAX_BUSY_RETRIES = 2;

/** One HTTP request (plus bounded busy retries), no re-auth handling (also used by the re-auth dialog itself). */
export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const repeatable = (opts.method ?? "GET") === "GET" || Boolean(opts.idempotencyKey);
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestOnce<T>(path, opts);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 503 || !repeatable || attempt >= MAX_BUSY_RETRIES || opts.signal?.aborted) throw e;
      const waitMs = Math.min(3, e.retryAfterSeconds ?? 1) * 1000 * (0.5 + Math.random() / 2);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

async function requestOnce<T>(path: string, opts: RequestOptions): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}), Accept: "application/json" };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  // Caller aborts propagate as AbortError; our own deadline becomes a Timeout ApiError.
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  if (opts.signal?.aborted) ctrl.abort();
  else opts.signal?.addEventListener("abort", onAbort, { once: true });
  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method: opts.method ?? "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: "same-origin",
      signal: ctrl.signal,
    });
  } catch (e) {
    if (timedOut) throw new ApiError(0, "Timeout", "The server took too long to respond — check the connection and try again");
    if ((e as { name?: string })?.name === "AbortError") throw e;
    throw new ApiError(0, "NetworkError", "Network error — check the connection and try again");
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
  let payload: { ok?: boolean; data?: T; error?: { code?: string; message?: string; details?: unknown } } | null = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (res.ok && payload?.ok !== false) {
    // An enveloped `data: null` is a real answer ("none yet"), not a reason to hand back the envelope itself
    // (that made e.g. a missing reconciliation render as an empty record with a Complete button).
    const enveloped = payload !== null && typeof payload === "object" && "ok" in payload && "data" in payload;
    return (enveloped ? payload!.data : (payload as unknown)) as T;
  }
  const retry = Number(res.headers.get("retry-after"));
  throw new ApiError(
    res.status,
    payload?.error?.code ?? `HTTP${res.status}`,
    payload?.error?.message ?? (res.status >= 500 ? "Something went wrong on the server" : `Request failed (${res.status})`),
    payload?.error?.details,
    Number.isFinite(retry) && retry > 0 ? retry : undefined
  );
}

/** Human-readable message for any thrown value. */
/**
 * A request rejected by input validation carries the generic message "Validation failed" and the reasons in
 * `details` (zod's flatten: formErrors, fieldErrors). Screens that show the error as one line (ErrorState, toasts)
 * would otherwise say only "Validation failed": give them the first actual reason.
 */
function specificValidationMessage(e: ApiError): string | null {
  if (e.message && e.message !== "Validation failed") return null;
  const d = e.details as { formErrors?: string[]; fieldErrors?: Record<string, string[] | undefined> } | undefined;
  const reasons = [...(d?.formErrors ?? []), ...Object.values(d?.fieldErrors ?? {}).flatMap((v) => v ?? [])].filter(Boolean);
  return reasons[0] ?? null;
}

/** "in 45 seconds" / "in 2 minutes": the wait, as a person would say it. */
export function waitPhrase(seconds: number | undefined): string {
  const s = Math.max(1, Math.round(seconds ?? 60));
  if (s < 90) return `in ${s} second${s === 1 ? "" : "s"}`;
  const m = Math.round(s / 60);
  return `in ${m} minute${m === 1 ? "" : "s"}`;
}

/**
 * A refusal for a missing permission, in the words of the permission (UX fix list 2026-11-25): what the role cannot do
 * and who can change it, instead of the permission's code name.
 */
export function forbiddenMessage(message: string): string {
  const m = /^Missing permission "([a-z_.]+)"/.exec(message);
  const label = m ? (PERMISSION_LABELS as Record<string, string>)[m[1]] : undefined;
  if (!label) return message || "Your role can't do this here. Ask the Owner if you need it.";
  return `Your role can't do this: “${label}”. Ask the Owner to allow it in Settings › Roles & permissions.`;
}

export function describeError(e: unknown): string {
  if (e instanceof ApiError) {
    switch (e.kind) {
      case "network": return "Can't reach RESTORA. Check the internet or Wi-Fi, then try again.";
      case "unauthorized": return "You've been signed out. Sign in again to carry on.";
      case "forbidden": return forbiddenMessage(e.message);
      case "rate_limited": return `Too many tries in a short time. Try again ${waitPhrase(e.retryAfterSeconds)}.`;
      case "server": return "RESTORA couldn't finish that. Try again in a moment; if it keeps happening, tell the Owner what you were doing and when.";
      case "validation": return specificValidationMessage(e) ?? e.message;
      default: return e.message;
    }
  }
  return e instanceof Error ? e.message : "Unexpected error";
}

/**
 * Non-JSON download (CSV exports). Same session, error envelope and error
 * mapping as `api`; success returns the body as a Blob plus the server's
 * filename (Content-Disposition) and response headers.
 */
export async function apiDownload(path: string, opts: Pick<RequestOptions, "method" | "body" | "query"> = {}): Promise<{ blob: Blob; filename: string; headers: Headers }> {
  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method: opts.method ?? "GET",
      headers: { Accept: "text/csv, application/json", ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, "NetworkError", "Network error — check the connection and try again");
  }
  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string; details?: unknown } } | null;
    const retry = Number(res.headers.get("retry-after"));
    throw new ApiError(res.status, payload?.error?.code ?? `HTTP${res.status}`, payload?.error?.message ?? `Request failed (${res.status})`, payload?.error?.details, Number.isFinite(retry) && retry > 0 ? retry : undefined);
  }
  const filename = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "export.csv";
  return { blob: await res.blob(), filename, headers: res.headers };
}

/** Hand a downloaded Blob to the browser as a file. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
