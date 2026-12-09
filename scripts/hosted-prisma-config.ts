/**
 * Hosted (Antideploy) Prisma CLI policy. It is loaded ONLY through the `prisma.config.ts` that
 * deploy/antideploy/build-upload.mjs writes into the upload. The repository root has no Prisma config on purpose:
 * development, the tests and the desktop app keep prisma/schema.prisma (SQLite), its migrations and Prisma's own
 * .env loading.
 *
 * Antideploy runs `npx prisma migrate deploy` before it releases a version when the upload has a Prisma migrations
 * folder (prisma/migrations), and `npx prisma db push` when it has none. In the image this policy gives Prisma:
 *   - the schema prisma/postgres/schema.prisma (scripts/pg-schema.mjs output: staged by the builder, regenerated
 *     byte-for-byte by the image build);
 *   - the migration history prisma/migrations: the builder's SHA-256-verified copy of the committed
 *     prisma/postgres/migrations, the only approved source of the hosted schema;
 *   - for `migrate deploy` and `migrate status`, the database's DIRECT endpoint (directDatabaseUrl, shared with
 *     scripts/hosted-migrate.mjs): Prisma Migrate holds a session advisory lock that Neon's transaction pooler (the
 *     DATABASE_URL the platform sets) cannot keep. The running app keeps the pooled DATABASE_URL.
 * Before ANY database command, the same server / database environment guard as scripts/hosted-migrate.mjs runs here
 * (INF-02: Antideploy runs its migration step before the container starts, so before hosted-migrate.mjs). On a
 * production server `migrate deploy` also needs the migration gate: an approved schema target and the backup recorded
 * for it (migrationGateProblems). A missing or wrong setting exits 1 before Prisma reads a schema or connects; the
 * platform's migration step fails, nothing is migrated, and the previous version keeps serving.
 * Every other command fails closed: exit 1 while this config loads, before Prisma reads a schema or opens a database
 * connection. That covers `db push` (tables without the committed history or the append-only triggers), `db execute`,
 * `db seed`, `db pull`, `migrate dev` / `reset` / `resolve` / `diff`, `studio` and anything unknown. A refused
 * command is never reported as done.
 * No seed is configured and nothing here reads a .env file (a Prisma config file also turns Prisma's own .env loading
 * off).
 */
import path from "node:path";
import { directDatabaseUrl, environmentGuardProblems, HostedMigrateError, migrationGateProblems } from "./hosted-migrate.mjs";

export const HOSTED_SCHEMA = "prisma/postgres/schema.prisma";
export const HOSTED_MIGRATIONS = "prisma/migrations";

/** The commands the image needs; `true` marks the ones that connect to the database (they get the direct endpoint). */
export const ALLOWED_COMMANDS: ReadonlyMap<string, boolean> = new Map([
  ["", false], // `prisma`, `prisma --help`, `prisma --version`
  ["version", false],
  ["generate", false], // the image build (scripts/prisma-generate-for-target.mjs)
  ["validate", false],
  ["migrate deploy", true], // Antideploy's migration step, and scripts/hosted-migrate.mjs at start-up
  ["migrate status", true],
]);

/** Commands that take a sub-command. */
const GROUPS = new Set(["db", "migrate"]);
/** Prisma flags whose value is the next argument, so that value is not read as a command word. */
const VALUE_FLAGS = new Set([
  "--schema",
  "--config",
  "--url",
  "--file",
  "--name",
  "--generator",
  "--applied",
  "--rolled-back",
  "--shadow-database-url",
  "--from-url",
  "--to-url",
  "--from-schema-datamodel",
  "--to-schema-datamodel",
  "--from-schema-datasource",
  "--to-schema-datasource",
  "--from-migrations",
  "--to-migrations",
  "--port",
  "--browser",
  "--hostname",
]);

/** The Prisma command in an argument list, e.g. "migrate deploy", "db push", "generate"; "" when there is none. */
export function prismaCommand(argv: readonly string[]): string {
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && VALUE_FLAGS.has(arg)) i++;
      continue;
    }
    words.push(arg);
  }
  if (words.length === 0) return "";
  return GROUPS.has(words[0]) ? `${words[0]} ${words[1] ?? ""}`.trim() : words[0];
}

export type HostedPrismaConfig = { schema: string; migrations: { path: string } };

/**
 * The hosted Prisma config, or a refusal: `exit(1)` before Prisma reads a schema or connects. For a database command
 * it points DATABASE_URL, in this CLI process only, at the direct endpoint.
 */
export function hostedPrismaConfig(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
  exit: (code: number) => never = (code) => process.exit(code),
  root: string = process.cwd(),
): HostedPrismaConfig {
  const command = prismaCommand(argv);
  const refuse = (why: string): never => {
    console.error(`hosted prisma.config.ts: REFUSED \`prisma ${argv.join(" ")}\`. ${why} Nothing was read from or written to the database.`);
    return exit(1);
  };
  if (!ALLOWED_COMMANDS.has(command)) {
    refuse(
      command === "db push"
        ? "The hosted database takes its schema only from the committed PostgreSQL migrations (prisma migrate deploy); db push would create tables without that history or the append-only triggers. Antideploy runs it only when the upload has no prisma/migrations folder."
        : "In the hosted image Prisma runs only `migrate deploy` (the committed PostgreSQL history), `migrate status`, `generate`, `validate` and `version`.",
    );
  }
  if (ALLOWED_COMMANDS.get(command)) {
    // The guard comes first: an unsafe environment is refused before the URL is even parsed or rewritten.
    const problems = environmentGuardProblems(env);
    if (problems.length === 0 && command === "migrate deploy") problems.push(...migrationGateProblems(env, path.join(root, HOSTED_MIGRATIONS)));
    if (problems.length) refuse(`The server / database environment is not safe to migrate:\n- ${problems.join("\n- ")}\n`);
    try {
      env.DATABASE_URL = directDatabaseUrl(env);
    } catch (e) {
      refuse(e instanceof HostedMigrateError ? `${e.message}.` : "The direct database URL could not be prepared.");
    }
  }
  return { schema: HOSTED_SCHEMA, migrations: { path: HOSTED_MIGRATIONS } };
}
