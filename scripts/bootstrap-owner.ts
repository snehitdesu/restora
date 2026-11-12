/**
 * One-time first-owner bootstrap for a fresh (migrated, EMPTY) database.
 *
 *   npm run bootstrap:owner                       (prompts for the password)
 *   echo "<password>" | npm run bootstrap:owner -- --password-stdin
 *
 * Configuration (environment):
 *   BOOTSTRAP_ORG_NAME, BOOTSTRAP_OUTLET_NAME, BOOTSTRAP_OUTLET_CODE,
 *   BOOTSTRAP_OWNER_NAME, BOOTSTRAP_OWNER_EMAIL           (required)
 *   BOOTSTRAP_TIMEZONE (default Asia/Kolkata), BOOTSTRAP_CURRENCY (default INR)
 *   BOOTSTRAP_OWNER_PASSWORD  (optional fallback for non-interactive runs;
 *                              prefer --password-stdin so it is not left in the env)
 *   DATABASE_URL              (as for the app; Prisma also reads .env)
 *
 * Which database: the hosted restaurant lives in PostgreSQL; an installed desktop has its own SQLite file and
 * its own first-run wizard. The two are separate restaurants even with the same owner email. To make sure a
 * hosted bootstrap can never land in a SQLite file (or the reverse), name the database you mean:
 *
 *   npm run bootstrap:owner -- --expect-provider postgresql      (or BOOTSTRAP_EXPECT_PROVIDER=postgresql)
 *
 * With it, the script refuses before reading the password unless DATABASE_URL is that kind of database.
 * The kind of database (never its address or credentials) is printed either way.
 *
 * Refuses to run if any organization or user exists. Never prints the password.
 * Exit codes: 0 created, 1 bad/missing configuration or input, 2 already initialized, 3 unexpected error.
 */
import { PrismaClient } from "@prisma/client";
import { ZodError } from "zod";
import { bootstrapOwner, ALREADY_INITIALIZED } from "@/server/services/bootstrap";
import { PASSWORD_MIN_LENGTH } from "@/constants/password";

const REQUIRED = ["BOOTSTRAP_ORG_NAME", "BOOTSTRAP_OUTLET_NAME", "BOOTSTRAP_OUTLET_CODE", "BOOTSTRAP_OWNER_NAME", "BOOTSTRAP_OWNER_EMAIL"] as const;

function fail(code: number, message: string): never {
  process.stderr.write(`bootstrap: ${message}\n`);
  process.exit(code);
}

type Provider = "postgresql" | "sqlite";
const PROVIDER_NAME: Record<Provider, string> = { postgresql: "PostgreSQL (hosted RESTORA)", sqlite: "SQLite (a local file, as RESTORA Desktop uses)" };

/** The kind of database DATABASE_URL names, from its scheme only. Nothing else about the URL is read or printed. */
function databaseProvider(url: string | undefined): Provider | null {
  const v = url?.trim() ?? "";
  if (/^postgres(ql)?:\/\//i.test(v)) return "postgresql";
  if (/^file:/i.test(v)) return "sqlite";
  return null;
}

function expectedProvider(): Provider | null {
  const at = process.argv.indexOf("--expect-provider");
  const raw = (at >= 0 ? process.argv[at + 1] : process.env.BOOTSTRAP_EXPECT_PROVIDER)?.trim().toLowerCase();
  if (!raw) return null;
  if (raw === "postgresql" || raw === "postgres") return "postgresql";
  if (raw === "sqlite") return "sqlite";
  return fail(1, `--expect-provider must be "postgresql" or "sqlite"`);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

/** Read a line from the terminal without echoing it. */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(value);
        }
        if (c === "\u0003") {
          stdin.setRawMode(false);
          return reject(new Error("Cancelled"));
        }
        if (c === "\u007f" || c === "\b") value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on("data", onData);
  });
}

async function readPassword(): Promise<string> {
  if (process.argv.includes("--password-stdin")) return readStdin();
  if (process.stdin.isTTY) {
    process.stdout.write(`Owner password (min ${PASSWORD_MIN_LENGTH} characters, letters plus a number or symbol).\n`);
    const first = await promptHidden("Password: ");
    const second = await promptHidden("Repeat password: ");
    if (first !== second) fail(1, "passwords do not match");
    return first;
  }
  const fromEnv = process.env.BOOTSTRAP_OWNER_PASSWORD;
  if (fromEnv) return fromEnv;
  return fail(1, "no password: pipe it with --password-stdin, run interactively, or set BOOTSTRAP_OWNER_PASSWORD");
}

async function main() {
  const missing = REQUIRED.filter((k) => !process.env[k]?.trim());
  if (missing.length) fail(1, `missing required configuration: ${missing.join(", ")}`);

  // Prisma loads .env when the client is created, so the URL is read after that.
  const prisma = new PrismaClient({ log: ["error"] });
  const expected = expectedProvider();
  const actual = databaseProvider(process.env.DATABASE_URL);
  if (expected && actual !== expected) {
    await prisma.$disconnect();
    fail(1, `this run is for ${PROVIDER_NAME[expected]}, but DATABASE_URL is ${actual ? PROVIDER_NAME[actual] : "not set to a PostgreSQL or SQLite database"}. Nothing was created.`);
  }
  process.stdout.write(`bootstrap: target database is ${actual ? PROVIDER_NAME[actual] : "of an unrecognized kind"}${expected ? " (as expected)" : ""}.
`);
  const ownerPassword = await readPassword();

  try {
    const result = await bootstrapOwner(prisma, {
      organizationName: process.env.BOOTSTRAP_ORG_NAME!,
      outletName: process.env.BOOTSTRAP_OUTLET_NAME!,
      outletCode: process.env.BOOTSTRAP_OUTLET_CODE!,
      timezone: process.env.BOOTSTRAP_TIMEZONE || undefined,
      currency: process.env.BOOTSTRAP_CURRENCY || undefined,
      ownerName: process.env.BOOTSTRAP_OWNER_NAME!,
      ownerEmail: process.env.BOOTSTRAP_OWNER_EMAIL!,
      ownerPassword,
    });
    process.stdout.write(
      `bootstrap: created organization ${result.organizationId}, outlet ${result.outletId} and owner ${result.ownerEmail} (${result.ownerId}).\n` +
        "bootstrap: sign in at /login with the owner email and the password you entered.\n"
    );
  } catch (e) {
    if (e instanceof ZodError) fail(1, `invalid configuration: ${e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`);
    const err = e as { name?: string; message?: string; details?: { fieldErrors?: { password?: string[] } } };
    if (err.message === ALREADY_INITIALIZED) fail(2, ALREADY_INITIALIZED);
    if (err.name === "ValidationError") fail(1, `password rejected: ${(err.details?.fieldErrors?.password ?? [err.message]).join("; ")}`);
    if (err.name?.startsWith("PrismaClient")) fail(3, `database error: ${err.message?.split("\n").filter(Boolean).slice(-1)[0] ?? "unknown"}`);
    fail(3, `unexpected error: ${err.message ?? String(e)}`);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
