/**
 * Host / Origin trust policy (AUTH-05, AUTH-07). Edge-safe: no Node APIs, so the middleware and the Node route
 * handlers share one implementation.
 *
 * AUTH-05 — RESTORA Desktop (AHAROS_DESKTOP=1). The local server binds 127.0.0.1 only (desktop/main/processes.ts); the
 * window loads http://localhost:<port> (Chromium maps "localhost" to 127.0.0.1, desktop/main/main.ts) and the main
 * process calls http://127.0.0.1:<port>. A DNS-rebinding page (attacker.example resolving to 127.0.0.1) reaches the
 * same socket but its browser sends `Host: attacker.example:<port>` — and, for the browser, that page IS same-origin,
 * so an Origin check alone cannot stop it. The desktop server therefore answers only requests addressed to a loopback
 * NAME it actually serves: "localhost" or "127.0.0.1" (any port: the port is not what rebinding changes). There is no
 * reverse proxy in front of the desktop server, so X-Forwarded-Host is never honoured there.
 *
 * Hosted deployments are not restricted by Host here (their edge / proxy routes by Host; the configured public origin
 * is checked by assertSameOrigin).
 *
 * Forwarded hosts (hosted). Each proxy appends to X-Forwarded-Host as it does to X-Forwarded-For, so only the last
 * TRUSTED_PROXY_HOPS entries were written by proxies this deployment trusts — the same rule clientIp uses for the
 * client address. Entries further left came from the client and are ignored.
 */

/** Loopback names the desktop server answers to. "[::1]" is absent on purpose: the server listens on IPv4 only. */
export const DESKTOP_HOSTNAMES: readonly string[] = ["localhost", "127.0.0.1"];

export function isDesktopServer(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AHAROS_DESKTOP === "1";
}

/** Proxy hops in front of a hosted deployment (TRUSTED_PROXY_HOPS, 1..10, default 1). */
export function trustedProxyHops(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.TRUSTED_PROXY_HOPS ?? 1);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 1;
}

/**
 * The host name (lower case, without port; IPv6 keeps its brackets) of a Host header value, or null when it is
 * missing or malformed (userinfo, path, spaces, empty name, bad port).
 */
export function hostnameOf(host: string | null | undefined): string | null {
  const h = host?.trim().toLowerCase();
  if (!h || h.length > 255) return null;
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::(\d{1,5}))?$/.exec(h);
  if (!m) return null;
  if (m[2] !== undefined && Number(m[2]) > 65535) return null;
  const name = m[1].replace(/\.$/, "");
  return name || null;
}

/** Desktop: is this Host one the local server serves? Anywhere else: always true (no Host restriction). */
export function desktopHostAllowed(host: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isDesktopServer(env)) return true;
  const name = hostnameOf(host);
  return name !== null && DESKTOP_HOSTNAMES.includes(name);
}

/** The X-Forwarded-Host entries written by trusted proxies (none on the desktop, which has no proxy). Lower case. */
export function trustedForwardedHosts(header: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string[] {
  if (isDesktopServer(env) || !header) return [];
  const chain = header.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return chain.slice(-trustedProxyHops(env));
}

export type MissingOriginDecision = "allow" | "reject";

/**
 * AUTH-07: an unsafe request without an Origin header.
 *
 * Every current browser sends Origin on cross-origin requests and on POST / PUT / PATCH / DELETE (fetch, XHR and form
 * submissions), and also sends the Sec-Fetch-Site fetch-metadata header, which a page cannot set or remove. So:
 *  - Sec-Fetch-Site present: a browser. Only "same-origin" is accepted without an Origin; "same-site", "cross-site"
 *    and "none" are refused — a missing Origin no longer waves a browser request through.
 *  - No Sec-Fetch-Site and no Origin: not a browser (the desktop main process, server-to-server callers, scripts). Such
 *    a client holds only its own credentials, never a victim browser's cookies, so it is not a CSRF vector; the route
 *    still authenticates it. A browser too old to send either header is additionally covered by the SameSite=Lax
 *    session cookie.
 * The Referer header is never consulted.
 */
export function missingOriginDecision(secFetchSite: string | null | undefined): MissingOriginDecision {
  if (secFetchSite === null || secFetchSite === undefined) return "allow";
  return secFetchSite.trim().toLowerCase() === "same-origin" ? "allow" : "reject";
}
