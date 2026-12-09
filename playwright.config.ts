/**
 * Browser E2E tests against the REAL application: production build (`next start`),
 * real API routes, real services, real SQLite database (isolated prisma/e2e.db,
 * rebuilt + seeded on every run by e2e/prepare-db.ts). No API mocking except in
 * e2e/error-states.spec.ts, which deliberately injects failures.
 *
 * Run: `npm run e2e` (builds, then tests). Requires `npx playwright install chromium` once.
 */
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3210);
// SQLite by default; E2E_DATABASE_URL=postgresql://… runs the same suite on PostgreSQL
// (client generated from prisma/postgres/schema.prisma; that database is force-reset).
const E2E_DB_URL = process.env.E2E_DATABASE_URL ?? `file:${path.join(process.cwd(), "prisma", "e2e.db").replace(/\\/g, "/")}`;
// AUTH-03: a production-mode server on PostgreSQL refuses to start unless its rate limits are shared through the
// database (src/server/config/env.ts sharedRateLimitDeployment). Without this the PostgreSQL run never starts (P2-R21).
// SQLite runs keep the default per-process store, as before.
const E2E_RATE_LIMIT_STORE: Record<string, string> = /^postgres(ql)?:\/\//i.test(E2E_DB_URL) ? { RATE_LIMIT_STORE: "database" } : {};

export default defineConfig({
  testDir: "e2e",
  // The investor and acceptance suites have their own server, database and test bank (UPI emulator) setup (playwright.investor.config.ts, playwright.acceptance.config.ts).
  testIgnore: ["investor/**", "acceptance/**"],
  // One shared server + database: run serially for deterministic state.
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { outputFolder: "e2e/.report", open: "never" }]],
  outputDir: "e2e/.results",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 15_000,
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    // A project's testIgnore replaces the top-level one, so it repeats it.
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } }, dependencies: ["setup"], testIgnore: ["investor/**", "acceptance/**", /guest-phones\.spec\.ts/] },
    // Roadmap G-28: the guest QR pages as a small Android phone shows them (Chromium, touch, 360 × 640 at 3×).
    { name: "guest-phone", testMatch: /guest-phones\.spec\.ts/, use: { ...devices["Pixel 5"], viewport: { width: 360, height: 640 }, deviceScaleFactor: 3 }, dependencies: ["setup"] },
  ],
  webServer: {
    command: `npx tsx e2e/prepare-db.ts && npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}/login`,
    reuseExistingServer: false,
    timeout: 240_000,
    stdout: "pipe",
    stderr: "pipe",
    // NODE_ENV=production exercises the real build; provide a non-placeholder
    // AUTH_SECRET so production env validation (instrumentation) passes for the
    // disposable e2e deployment.
    // ALLOW_MOCK_PROVIDERS: this disposable, non-public deployment uses the
    // development payment gateway (guest QR online payments, e2e/qr-transaction.spec.ts).
    // PUBLIC_BASE_URL: campaigns refuse to send without the address behind every unsubscribe link (e2e/growth.spec.ts).
    // SESSION_IDLE_TIMEOUT_SECONDS: the specs reuse the sessions auth.setup signs in once, and the accessibility /
    // responsive sweeps alone can run past the 15-minute default on a slower machine, after which every later spec
    // using a stored session gets 401 (measured locally: 16 failures after a 34-minute run). Idle expiry itself is
    // tested in tests/auth/session-security.test.ts.
    // RESTORA_*_ENVIRONMENT / PRODUCTION_DATABASE_HOST: on PostgreSQL this is a production-mode server with no platform
    // variable, which must declare itself (src/server/config/database-environment.mjs). It is a disposable non-production
    // server, so "staging"; the production host label is a reserved .invalid name that no test database can have.
    env: { DATABASE_URL: E2E_DB_URL, NODE_ENV: "production", AUTH_SECRET: "e2e-test-auth-secret-not-a-real-production-value-0123456789", ALLOW_MOCK_PROVIDERS: "true", PUBLIC_BASE_URL: `http://localhost:${PORT}`, SESSION_IDLE_TIMEOUT_SECONDS: "14400", RESTORA_DEPLOYMENT_ENVIRONMENT: "staging", RESTORA_DATABASE_ENVIRONMENT: "staging", PRODUCTION_DATABASE_HOST: "production-database.invalid", ...E2E_RATE_LIMIT_STORE },
  },
});
