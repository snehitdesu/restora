import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * RESTORA marketing website: its own Next.js app, deployed on its own.
 *
 * It never talks to a restaurant server: no database, no API of RESTORA Desktop, no session. Every resource it loads is
 * same-origin (fonts are self-hosted by next/font at build time); /download/<target> redirects to the release host, a
 * top-level navigation that CSP does not govern.
 */
const dev = process.env.NODE_ENV !== "production";

const csp = [
  "default-src 'self'",
  // App Router hydration uses inline scripts; without per-request nonces script-src needs 'unsafe-inline'.
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? " ws: wss:" : ""}`,
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), browsing-topics=()" },
  ...(dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // This folder is the root (not the restaurant app that contains it in the repository).
  outputFileTracingRoot: path.dirname(fileURLToPath(import.meta.url)),
  reactStrictMode: true,
  poweredByHeader: false,
  eslint: { ignoreDuringBuilds: true }, // `npm run lint` runs it explicitly
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
