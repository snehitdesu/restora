/**
 * scripts/hosted-migrate.mjs: the hosted start-up step derives the DIRECT database endpoint for `prisma migrate deploy`
 * (a transaction-mode pooler cannot hold Prisma Migrate's advisory lock) and fails closed without echoing a URL.
 * Every credential below is invented.
 */
import { describe, expect, it, vi } from "vitest";
import { EXPECTED_MIGRATION } from "../../src/server/ops/readiness";
import { directDatabaseUrl, environmentGuardProblems, historyDirFor, HostedMigrateError, main, maskUrls, migrationGateProblems, noMigrationsFound, shippedMigrations } from "../../scripts/hosted-migrate.mjs";

const POOLED = "postgresql://neondb_owner:npg_FAKE0pass@ep-quiet-sun-a1b2c3d4-pooler.c-4.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";

describe("hosted-migrate: direct database URL", () => {
  it("turns Neon's pooled host into its direct host and keeps credentials, database and options", () => {
    const u = new URL(directDatabaseUrl({ DATABASE_URL: POOLED }));
    expect(u.hostname).toBe("ep-quiet-sun-a1b2c3d4.c-4.ap-southeast-1.aws.neon.tech");
    expect([u.username, u.password, u.pathname]).toEqual(["neondb_owner", "npg_FAKE0pass", "/neondb"]);
    expect(u.searchParams.get("sslmode")).toBe("require");
    expect(u.searchParams.get("channel_binding")).toBe("require");
    expect(u.searchParams.get("connect_timeout")).toBe("30");
  });

  it("keeps percent-encoded credentials exactly", () => {
    const u = new URL(directDatabaseUrl({ DATABASE_URL: "postgres://app%40x:p%2Fa%3As%23s@ep-a-b-pooler.region.aws.neon.tech:5432/db" }));
    expect([decodeURIComponent(u.username), decodeURIComponent(u.password), u.port]).toEqual(["app@x", "p/a:s#s", "5432"]);
  });

  it("uses a host that is not a pooler unchanged, and keeps an explicit connect_timeout", () => {
    const u = new URL(directDatabaseUrl({ DATABASE_URL: "postgresql://u:p@db.internal:5432/app?connect_timeout=5" }));
    expect(u.host).toBe("db.internal:5432");
    expect(u.searchParams.get("connect_timeout")).toBe("5");
  });

  it("prefers DIRECT_DATABASE_URL when it is set", () => {
    const u = new URL(directDatabaseUrl({ DATABASE_URL: POOLED, DIRECT_DATABASE_URL: "postgresql://u:p@ep-direct.example.neon.tech/neondb" }));
    expect(u.hostname).toBe("ep-direct.example.neon.tech");
  });

  it("refuses, without echoing the value: no URL, a non-PostgreSQL URL, an unknown pooler, a pooled DIRECT_DATABASE_URL", () => {
    const cases: Record<string, string | undefined>[] = [
      {},
      { DATABASE_URL: "   " },
      { DATABASE_URL: "file:./prisma/dev.db" },
      { DATABASE_URL: "mysql://u:secret-value@h/db" },
      { DATABASE_URL: "not a url secret-value" },
      { DATABASE_URL: "postgresql://u:secret-value@pgbouncer.internal:6432/db" },
      { DATABASE_URL: "postgresql://u:secret-value@my-pooler.example.com/db" },
      { DIRECT_DATABASE_URL: "postgresql://u:secret-value@ep-x-pooler.region.aws.neon.tech/db" },
    ];
    for (const env of cases) {
      let error: unknown;
      try {
        directDatabaseUrl(env);
      } catch (e) {
        error = e;
      }
      expect(error, JSON.stringify(Object.keys(env))).toBeInstanceOf(HostedMigrateError);
      expect((error as Error).message).not.toContain("secret-value");
    }
  });

  it("treats an empty or missing history as a failure, never as up to date", () => {
    expect(noMigrationsFound("No migration found in prisma/migrations")).toBe(true);
    expect(noMigrationsFound("No migrations found in prisma\\migrations")).toBe(true);
    expect(noMigrationsFound("32 migrations found in prisma/migrations\n\nNo pending migrations to apply.")).toBe(false);
    expect(noMigrationsFound("All migrations have been successfully applied.")).toBe(false);
  });

  it("masks every URL in passed-through output", () => {
    expect(maskUrls(`Datasource "db": PostgreSQL at ${POOLED} and https://x.example/y?z=1`)).toBe('Datasource "db": PostgreSQL at postgresql://<redacted> and https://<redacted>');
  });
});

// Phase 2 WS-A3: the environment guard runs BEFORE `migrate deploy`, so an unclassified server, or one whose database
// is declared for another environment, never migrates. main() returns before any schema check or child process.
describe("hosted-migrate: server / database environment guard runs before migrating", () => {
  const PROD_HOST = "ep-quiet-sun-a1b2c3d4.c-4.ap-southeast-1.aws.neon.tech";
  const declared = { NODE_ENV: "production", DATABASE_URL: POOLED, RESTORA_DEPLOYMENT_ENVIRONMENT: "production", RESTORA_DATABASE_ENVIRONMENT: "production", PRODUCTION_DATABASE_HOST: PROD_HOST };

  it("passes a consistently declared production server (the pooled URL is the production host's pooler)", () => {
    expect(environmentGuardProblems(declared)).toEqual([]);
  });

  it("refuses an Antideploy-style server that declares nothing", () => {
    expect(environmentGuardProblems({ NODE_ENV: "production", DATABASE_URL: POOLED }).join("\n")).toMatch(/RESTORA_DEPLOYMENT_ENVIRONMENT is required/);
  });

  it("refuses a staging server pointed at the production database, by DATABASE_URL or DIRECT_DATABASE_URL", () => {
    const staging = { ...declared, RESTORA_DEPLOYMENT_ENVIRONMENT: "staging", RESTORA_DATABASE_ENVIRONMENT: "staging" };
    expect(environmentGuardProblems(staging).join("\n")).toMatch(/DATABASE_URL points at PRODUCTION_DATABASE_HOST/);
    const viaDirect = { ...staging, DATABASE_URL: "postgresql://u:p@ep-staging-1.example.neon.tech/db", DIRECT_DATABASE_URL: `postgresql://u:p@${PROD_HOST}/neondb` };
    expect(environmentGuardProblems(viaDirect).join("\n")).toMatch(/DIRECT_DATABASE_URL points at PRODUCTION_DATABASE_HOST/);
  });

  it("main() exits 1 before checking the schema or starting Prisma, and prints no URL or password", async () => {
    const errors: string[] = [];
    const err = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void errors.push(a.join(" ")));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      expect(await main({ NODE_ENV: "production", DATABASE_URL: POOLED, RESTORA_DATABASE_ENVIRONMENT: "staging" })).toBe(1);
      expect(log).not.toHaveBeenCalled(); // "applying committed PostgreSQL migrations" is never printed
    } finally {
      err.mockRestore();
      log.mockRestore();
    }
    const out = errors.join("\n");
    expect(out).toMatch(/refusing to migrate/);
    expect(out).not.toMatch(/is missing: build with/);
    expect(out).not.toMatch(/npg_FAKE0pass|postgres(ql)?:\/\//);
  });
});

// V6 release Phase C (INF-02): on production, main() also needs the approved schema target and the backup recorded
// for it, checked against the history this image ships, before any child process or connection.
describe("hosted-migrate: production migration gate", () => {
  const PROD_HOST = "ep-quiet-sun-a1b2c3d4.c-4.ap-southeast-1.aws.neon.tech";
  const POOLED_PROD = `postgresql://neondb_owner:npg_FAKE0pass@ep-quiet-sun-a1b2c3d4-pooler.c-4.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`;
  const prod = { DATABASE_URL: POOLED_PROD, RESTORA_DEPLOYMENT_ENVIRONMENT: "production", RESTORA_DATABASE_ENVIRONMENT: "production", PRODUCTION_DATABASE_HOST: PROD_HOST };
  // The repository root has no prisma.config.ts, so the history is the committed prisma/postgres/migrations.
  const latest = shippedMigrations(historyDirFor(process.cwd())).at(-1)!;

  it("reads the committed PostgreSQL history the way Prisma counts it", () => {
    const names = shippedMigrations(historyDirFor(process.cwd()));
    // Never fewer than the 51 known at 2026-11-28 (a deleted migration must fail the build); a new one needs no edit here.
    expect(names.length).toBeGreaterThanOrEqual(51);
    expect(names).toEqual([...names].sort());
    // The single hand-kept pin is EXPECTED_MIGRATION; `npm run migration:pin` updates it.
    expect(latest).toBe(EXPECTED_MIGRATION);
  });

  it("environment guard: NODE_ENV missing does not switch it off (hosted scripts always check)", () => {
    expect(environmentGuardProblems({ DATABASE_URL: POOLED_PROD }).join("\n")).toMatch(/RESTORA_DEPLOYMENT_ENVIRONMENT is required/);
  });

  it("gate: production needs RESTORA_MIGRATION_TARGET and RESTORA_PRE_MIGRATION_BACKUP bound to the newest migration", () => {
    const dir = historyDirFor(process.cwd());
    expect(migrationGateProblems(prod, dir).join("\n")).toMatch(/RESTORA_MIGRATION_TARGET is required[\s\S]*RESTORA_PRE_MIGRATION_BACKUP is required/);
    expect(migrationGateProblems({ ...prod, RESTORA_MIGRATION_TARGET: latest, RESTORA_PRE_MIGRATION_BACKUP: `${latest}:ref` }, dir)).toEqual([]);
    expect(migrationGateProblems({ ...prod, RESTORA_DEPLOYMENT_ENVIRONMENT: "staging", RESTORA_DATABASE_ENVIRONMENT: "staging", DATABASE_URL: "postgresql://u:p@ep-staging-2.example.invalid/db" }, dir)).toEqual([]);
  });

  it("main() refuses a production server without the gate before printing anything or starting Prisma", async () => {
    const errors: string[] = [];
    const err = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void errors.push(a.join(" ")));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      expect(await main({ ...prod, NODE_ENV: "production", RESTORA_MIGRATION_TARGET: latest }, process.cwd())).toBe(1);
      expect(log).not.toHaveBeenCalled();
    } finally {
      err.mockRestore();
      log.mockRestore();
    }
    const out = errors.join("\n");
    expect(out).toMatch(/refusing to migrate[\s\S]*RESTORA_PRE_MIGRATION_BACKUP is required/);
    expect(out).not.toMatch(/npg_FAKE0pass|postgres(ql)?:\/\//);
  });
});
