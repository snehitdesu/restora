/**
 * scripts/hosted-migrate.mjs: the hosted start-up step derives the DIRECT database endpoint for `prisma migrate deploy`
 * (a transaction-mode pooler cannot hold Prisma Migrate's advisory lock) and fails closed without echoing a URL.
 * Every credential below is invented.
 */
import { describe, expect, it } from "vitest";
import { directDatabaseUrl, HostedMigrateError, maskUrls, noMigrationsFound } from "../../scripts/hosted-migrate.mjs";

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
