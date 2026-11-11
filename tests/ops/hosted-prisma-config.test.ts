/**
 * scripts/hosted-prisma-config.ts: the hosted (Antideploy) Prisma policy behind the upload's prisma.config.ts.
 * First the command policy itself, then the real Prisma CLI (the version in package-lock) run in a temporary copy of the
 * hosted layout: `db push` is refused before Prisma reads a schema, `migrate deploy` goes to the PostgreSQL schema and the
 * hosted history on the direct endpoint, and no .env file is read. Every address is under .invalid (never resolvable)
 * and every credential is invented: no database is touched.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ALLOWED_COMMANDS, HOSTED_MIGRATIONS, HOSTED_SCHEMA, hostedPrismaConfig, prismaCommand } from "../../scripts/hosted-prisma-config";
import { HOSTED_PRISMA_CONFIG } from "../../deploy/antideploy/build-upload.mjs";
import { toPostgresSchema } from "../../scripts/pg-schema.mjs";

type Env = Record<string, string | undefined>;
const POOLED = "postgresql://hosted_user:not-a-real-password@ep-hosted-test-123-pooler.example.invalid/neondb?sslmode=require";
const DIRECT_HOST = "ep-hosted-test-123.example.invalid";

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}
const exitSpy = (code: number): never => {
  throw new Exit(code);
};

/** Runs the policy for an argument list; `code` is the exit code it asked for (null: the config was returned). */
function policy(argv: string[], env: Env = {}) {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    return { config: hostedPrismaConfig(argv, env, exitSpy), code: null as number | null, message: errors.mock.calls.flat().join("\n") };
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    return { config: null, code: e.code, message: errors.mock.calls.flat().join("\n") };
  } finally {
    errors.mockRestore();
  }
}

describe("hosted Prisma policy: which command is being run", () => {
  it("reads the command words and skips flags and their values", () => {
    const cases: Array<[string[], string]> = [
      [[], ""],
      [["--version"], ""],
      [["-v"], ""],
      [["--help"], ""],
      [["version"], "version"],
      [["db", "push"], "db push"],
      [["db", "push", "--accept-data-loss", "--skip-generate"], "db push"],
      [["--schema=prisma/schema.prisma", "db", "push"], "db push"],
      [["migrate", "deploy"], "migrate deploy"],
      [["migrate", "deploy", "--schema", "prisma/postgres/schema.prisma"], "migrate deploy"],
      [["--schema", "prisma/postgres/schema.prisma", "migrate", "deploy"], "migrate deploy"],
      [["generate", "--schema", "prisma/postgres/schema.prisma"], "generate"],
      [["db", "seed"], "db seed"],
      [["migrate"], "migrate"],
      [["--some-new-flag", "value", "migrate", "deploy"], "value"],
    ];
    for (const [argv, command] of cases) expect(prismaCommand(argv), argv.join(" ")).toBe(command);
  });

  it("allows exactly migrate deploy / status (database) and generate / validate / version / help (no database)", () => {
    expect([...ALLOWED_COMMANDS.keys()].sort()).toEqual(["", "generate", "migrate deploy", "migrate status", "validate", "version"]);
    expect([...ALLOWED_COMMANDS].filter(([, db]) => db).map(([c]) => c).sort()).toEqual(["migrate deploy", "migrate status"]);
  });
});

describe("hosted Prisma policy: refusals fail closed", () => {
  it("refuses db push, with the reason, and leaves the environment alone", () => {
    const env = { DATABASE_URL: POOLED };
    for (const argv of [["db", "push"], ["db", "push", "--accept-data-loss", "--skip-generate"], ["--schema=prisma/schema.prisma", "db", "push"]]) {
      const r = policy(argv, env);
      expect(r.code, argv.join(" ")).toBe(1);
      expect(r.config).toBeNull();
      expect(r.message).toMatch(/REFUSED/);
      expect(r.message).toMatch(/committed PostgreSQL migrations/);
      expect(r.message).toMatch(/prisma\/migrations/);
    }
    expect(env.DATABASE_URL).toBe(POOLED);
  });

  it("refuses every other command that could change the database outside the committed history, and anything unknown", () => {
    const refused = [
      ["db", "pull"],
      ["db", "execute", "--stdin"],
      ["db", "seed"],
      ["migrate", "dev"],
      ["migrate", "reset", "--force"],
      ["migrate", "resolve", "--applied", "20261004130000_baseline"],
      ["migrate", "diff", "--from-empty", "--to-schema-datamodel", "prisma/postgres/schema.prisma"],
      ["migrate"],
      ["db"],
      ["studio"],
      ["init"],
      ["format"],
      ["debug"],
      ["constructor"],
      ["toString"],
      ["--some-new-flag", "value", "migrate", "deploy"],
    ];
    for (const argv of refused) {
      const env = { DATABASE_URL: POOLED };
      const r = policy(argv, env);
      expect(r.code, argv.join(" ")).toBe(1);
      expect(env.DATABASE_URL, argv.join(" ")).toBe(POOLED);
    }
  });

  it("a database command without a usable URL is refused without echoing the value", () => {
    for (const env of [{}, { DATABASE_URL: "postgresql://u:secret-value@pgbouncer.internal:6432/db" }, { DATABASE_URL: "file:./dev.db" }]) {
      const r = policy(["migrate", "deploy"], { ...env });
      expect(r.code, JSON.stringify(Object.keys(env))).toBe(1);
      expect(r.message).not.toContain("secret-value");
    }
  });
});

describe("hosted Prisma policy: allowed commands", () => {
  it("returns the PostgreSQL schema and the hosted history, and no seed", () => {
    const r = policy(["migrate", "deploy"], { DATABASE_URL: POOLED });
    expect(r.code).toBeNull();
    expect(r.config).toEqual({ schema: HOSTED_SCHEMA, migrations: { path: HOSTED_MIGRATIONS } });
    expect([HOSTED_SCHEMA, HOSTED_MIGRATIONS]).toEqual(["prisma/postgres/schema.prisma", "prisma/migrations"]);
  });

  it("migrate deploy and migrate status use the direct endpoint, credentials kept", () => {
    for (const argv of [["migrate", "deploy"], ["migrate", "status"], ["migrate", "deploy", "--schema", "prisma/postgres/schema.prisma"]]) {
      const env: Env = { DATABASE_URL: POOLED };
      expect(policy(argv, env).code).toBeNull();
      const u = new URL(env.DATABASE_URL!);
      expect(u.hostname).toBe(DIRECT_HOST);
      expect([u.username, u.password, u.pathname, u.searchParams.get("sslmode")]).toEqual(["hosted_user", "not-a-real-password", "/neondb", "require"]);
    }
  });

  it("generate, validate, version and help need no database URL and change nothing", () => {
    for (const argv of [["generate", "--schema", "prisma/postgres/schema.prisma"], ["validate"], ["version"], ["--version"], []]) {
      const env: Env = {};
      const r = policy(argv, env);
      expect(r.code, argv.join(" ")).toBeNull();
      expect(env).toEqual({});
    }
  });
});

describe("hosted Prisma policy through the real Prisma CLI", () => {
  const cli = createRequire(import.meta.url).resolve("prisma/build/index.js");
  let dir: string;
  const baseEnv = () => {
    const env: NodeJS.ProcessEnv = { ...process.env, PRISMA_HIDE_UPDATE_MESSAGE: "1", CHECKPOINT_DISABLE: "1", NO_COLOR: "1" };
    delete env.DATABASE_URL;
    delete env.DIRECT_DATABASE_URL;
    return env;
  };
  const prisma = (args: string[], env: Env = {}) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: dir, env: { ...baseEnv(), ...env } as NodeJS.ProcessEnv, encoding: "utf8", timeout: 90_000 });
    return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
  };

  beforeAll(() => {
    // The hosted layout, as deploy/antideploy/build-upload.mjs stages it.
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "restora-hosted-prisma-"));
    const root = process.cwd();
    fs.writeFileSync(path.join(dir, "prisma.config.ts"), HOSTED_PRISMA_CONFIG);
    fs.mkdirSync(path.join(dir, "scripts"));
    for (const f of ["hosted-prisma-config.ts", "hosted-migrate.mjs"]) fs.copyFileSync(path.join(root, "scripts", f), path.join(dir, "scripts", f));
    fs.mkdirSync(path.join(dir, "prisma", "postgres"), { recursive: true });
    const sqlite = fs.readFileSync(path.join(root, "prisma", "schema.prisma"), "utf8");
    fs.writeFileSync(path.join(dir, "prisma", "schema.prisma"), sqlite);
    fs.writeFileSync(path.join(dir, "prisma", "postgres", "schema.prisma"), toPostgresSchema(sqlite));
    fs.cpSync(path.join(root, "prisma", "postgres", "migrations"), path.join(dir, "prisma", "migrations"), { recursive: true });
    // A decoy: if Prisma or the config read .env, this host would show up.
    fs.writeFileSync(path.join(dir, ".env"), "DATABASE_URL=postgresql://dotenv:dotenv@dotenv-must-not-load.invalid/x\n");
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("db push is refused (exit 1) before Prisma reads a schema or connects, with or without flags", () => {
    for (const args of [["db", "push"], ["db", "push", "--accept-data-loss", "--skip-generate"]]) {
      const r = prisma(args, { DATABASE_URL: POOLED });
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.out).toMatch(/REFUSED `prisma db push/);
      expect(r.out).not.toMatch(/Prisma schema loaded|Datasource|P1001|P1012/);
      expect(r.out).not.toContain("ep-hosted-test-123");
    }
  }, 120_000);

  it("db seed, db execute and migrate reset are refused the same way", () => {
    for (const args of [["db", "seed"], ["db", "execute", "--stdin"], ["migrate", "reset", "--force"]]) {
      const r = prisma(args, { DATABASE_URL: POOLED });
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.out).toMatch(/REFUSED/);
      expect(r.out).not.toMatch(/Prisma schema loaded|Datasource/);
    }
  }, 120_000);

  it("migrate deploy (Antideploy's exact command) loads the hosted config and the PostgreSQL schema and connects only to the direct endpoint", () => {
    const r = prisma(["migrate", "deploy"], { DATABASE_URL: POOLED });
    expect(r.status).not.toBe(0); // the .invalid host cannot be reached
    expect(r.out).toMatch(/Loaded Prisma config from prisma\.config\.ts/);
    expect(r.out).toMatch(/skipping environment variable loading/);
    expect(r.out).toMatch(/Prisma schema loaded from prisma[\\/]postgres[\\/]schema\.prisma/);
    expect(r.out).toMatch(/Datasource "db": PostgreSQL database "neondb"/);
    expect(r.out).toContain(DIRECT_HOST);
    expect(r.out).not.toContain("-pooler");
    expect(r.out).toMatch(/P1001/);
    expect(r.out).not.toContain("dotenv-must-not-load");
  }, 120_000);

  it("never reads .env: without DATABASE_URL in the environment migrate deploy is refused", () => {
    const r = prisma(["migrate", "deploy"]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/REFUSED.*DATABASE_URL is not set/s);
    expect(r.out).not.toContain("dotenv-must-not-load");
    expect(r.out).not.toMatch(/Prisma schema loaded/);
  }, 120_000);

  it("validate checks the PostgreSQL schema without connecting (Prisma 6.19 still needs DATABASE_URL to be set)", () => {
    const r = prisma(["validate"], { DATABASE_URL: POOLED });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/prisma[\\/]postgres[\\/]schema\.prisma is valid/);
    expect(r.out).not.toMatch(/P1001|Datasource/);
  }, 120_000);
});
