import path from "node:path";
import { fileURLToPath } from "node:url";
import { securityHeaders as buildSecurityHeaders, QR_SCANNER_PATH, SCANNER_PERMISSIONS_POLICY } from "./src/server/config/securityHeaders.mjs";

// Development keeps 'unsafe-eval' + ws: (HMR) in the CSP; production adds HSTS.
const securityHeaders = buildSecurityHeaders({ dev: process.env.NODE_ENV !== "production" });
// Guest order pages (/o/<orderId>) run Razorpay Checkout: its hosts are allowed there and nowhere else.
const checkoutHeaders = buildSecurityHeaders({ dev: process.env.NODE_ENV !== "production", paymentCheckout: true });

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The desktop build (npm run desktop:build) packages the self-contained server
  // that `output: "standalone"` produces; `next start` / the web build are unchanged.
  // It builds into its own directory so a `next dev` running in the same checkout
  // (which writes to .next) cannot mix its chunks into the packaged server.
  //
  // preloadEntriesOnStart (Next 15 default true) makes the server load every route and evaluate
  // every module at start-up, blocking its event loop for seconds: the desktop launcher's health
  // checks then fail ("database ping timed out" although the database is fine), and a stalled start
  // took 48.8 s to answer (the launcher gives up at 60 s). Off for the desktop server: each screen's
  // code loads when first opened.
  ...(process.env.AHAROS_STANDALONE === "1" ? { output: "standalone", distDir: ".next-desktop", experimental: { preloadEntriesOnStart: false } } : {}),
  // This checkout is the root. Without it Next infers the root from the nearest lockfile it finds
  // further up (a stray package-lock.json in the user's home folder did exactly that): the standalone
  // server then lands in .next-desktop/standalone/<path below that folder>/ and the desktop build
  // cannot find it, and file tracing may pull files from outside the project into the package.
  outputFileTracingRoot: path.dirname(fileURLToPath(import.meta.url)),
  // The download route reads dist-desktop/ under `next dev` only (src/site/release.ts), but the
  // file tracer follows that path and copied every built installer (1.3 GB incl. win-unpacked)
  // into the standalone server, so each desktop package embedded the previous one. (Next applies
  // this with Windows-separator paths that do not match on Windows; desktop/scripts/build.mjs also
  // strips it and fails the build if an installer artifact remains.)
  // Sign in with Google verifies Google's ID token with jose. Nothing else on the server loads jose, so the desktop
  // standalone build did not copy it and the Google routes answered 404 in the exe. Include it for those routes.
  outputFileTracingIncludes: { "/api/auth/google/**": ["./node_modules/jose/**/*"] },
  outputFileTracingExcludes: { "*": ["dist-desktop/**"] },
  reactStrictMode: true,
  poweredByHeader: false,
  eslint: {
    // Lint is run explicitly via `npm run lint`; do not fail production build on lint.
    ignoreDuringBuilds: true,
  },
  // The desktop app serves this same build and opens "/": it goes straight to the operator app
  // (sign-in when there is no session), never to the public website's home page. Decided at build
  // time (AHAROS_STANDALONE is the desktop build), so the hosted server keeps the website at "/".
  async redirects() {
    return process.env.AHAROS_STANDALONE === "1" ? [{ source: "/", destination: "/dashboard", permanent: false }] : [];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Later rules override the same header keys for matching paths.
      { source: "/o/:path*", headers: checkoutHeaders },
      // The staff QR scanner may use the camera (same origin); everywhere else keeps camera=().
      { source: QR_SCANNER_PATH, headers: [{ key: "Permissions-Policy", value: SCANNER_PERMISSIONS_POLICY }] },
      // API responses carry tenant data: never cache them in shared caches.
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
};

export default nextConfig;
