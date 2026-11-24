/**
 * Operator command: create an ADDITIONAL hosted RESTORA workspace (organization, first outlet, OWNER) on a database
 * that already has one. Public sign-up is not involved and is not opened. Rules: services/bootstrap.ts provisionOwner.
 * The first workspace of an empty database is bootstrap:owner's; this command refuses an empty database.
 *
 * Configuration (environment):
 *   PROVISION_ORG_NAME, PROVISION_OUTLET_NAME, PROVISION_OUTLET_CODE, PROVISION_OWNER_NAME, PROVISION_OWNER_EMAIL
 *   PROVISION_TIMEZONE (default Asia/Kolkata), PROVISION_CURRENCY (default INR)
 *   DATABASE_URL       a PostgreSQL database (never printed)
 *
 *   npm run provision:owner              interactive: type CREATE to confirm, then the owner password twice (hidden)
 *   npm run provision:owner -- --password-stdin    non-interactive (rehearsals): the password on stdin, and
 *                                        PROVISION_CONFIRM=CREATE in the environment instead of the typed confirmation
 *
 * Never prints the URL or the password. Exit codes: 0 created, 1 bad/missing configuration or input,
 * 2 refused (email or organization name in use, or an empty database), 3 unexpected error.
 */
import { PrismaClient } from "@prisma/client";
import { createInterface } from "node:readline/promises";
import { ZodError } from "zod";
import { PASSWORD_MIN_LENGTH } from "@/constants/password";
import { provisionOwner, NOT_INITIALIZED, ORGANIZATION_NAME_IN_USE, OWNER_EMAIL_IN_USE } from "@/server/services/bootstrap";

const REQUIRED = [
  "PROVISION_ORG_NAME",
  "PROVISION_OUTLET_NAME",
  "PROVISION_OUTLET_CODE",
  "PROVISION_OWNER_NAME",
  "PROVISION_OWNER_EMAIL",
] as const;

function fail(code: number, message: string): never {
  process.stderr.write("provision: " + message + "\n");
  process.exit(code);
}

/** Read one line from the terminal without echoing it. */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) return reject(new Error("interactive terminal required"));
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk: string) => {
      for (const character of chunk) {
        if (character === "\r" || character === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (character === "\u0003") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          reject(new Error("cancelled"));
          return;
        }
        if (character === "\u007f" || character === "\b") value = value.slice(0, -1);
        else value += character;
      }
    };
    stdin.on("data", onData);
  });
}

/** The password from stdin (non-interactive runs): one line; a byte-order mark and the line ending are dropped. */
async function readStdinPassword(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString("utf8").replace(/^﻿/, "").replace(/\r?\n$/, "");
}

async function readOwnerPassword(): Promise<string> {
  if (process.argv.includes("--password-stdin")) return readStdinPassword();
  process.stdout.write("Owner password (min " + PASSWORD_MIN_LENGTH + " characters, letters plus a number or symbol).\n");
  const first = await promptHidden("Password: ");
  const second = await promptHidden("Repeat password: ");
  if (first !== second) fail(1, "passwords do not match; nothing was created");
  return first;
}

async function confirmTarget(): Promise<void> {
  const summary =
    "Organization: " + process.env.PROVISION_ORG_NAME + "\n" +
    "Outlet: " + process.env.PROVISION_OUTLET_NAME + " (" + process.env.PROVISION_OUTLET_CODE + ")\n" +
    "Owner: " + process.env.PROVISION_OWNER_NAME + " <" + process.env.PROVISION_OWNER_EMAIL + ">\n";
  if (process.argv.includes("--password-stdin")) {
    // stdin carries the password, so the confirmation comes from the environment.
    process.stdout.write(summary);
    if (process.env.PROVISION_CONFIRM !== "CREATE") fail(1, "non-interactive run: set PROVISION_CONFIRM=CREATE to confirm; nothing was created");
    return;
  }
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await input.question(summary + "This creates a new workspace in the PostgreSQL database. Type CREATE to continue: ");
  input.close();
  if (answer.trim() !== "CREATE") fail(1, "confirmation did not match; nothing was created");
}

async function main(): Promise<void> {
  const missing = REQUIRED.filter((name) => !process.env[name]?.trim());
  if (missing.length) fail(1, "missing configuration: " + missing.join(", "));

  const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
  if (!/^postgres(?:ql)?:\/\//i.test(databaseUrl)) fail(1, "DATABASE_URL must point to PostgreSQL. Nothing was created.");
  process.stdout.write("provision: target database is PostgreSQL.\n");

  await confirmTarget();
  let ownerPassword: string;
  try {
    ownerPassword = await readOwnerPassword();
  } catch {
    fail(1, "could not read the password; nothing was created");
  }

  const db = new PrismaClient({ log: ["error"] });
  try {
    const result = await provisionOwner(db, {
      organizationName: process.env.PROVISION_ORG_NAME!,
      outletName: process.env.PROVISION_OUTLET_NAME!,
      outletCode: process.env.PROVISION_OUTLET_CODE!,
      timezone: process.env.PROVISION_TIMEZONE || undefined,
      currency: process.env.PROVISION_CURRENCY || undefined,
      ownerName: process.env.PROVISION_OWNER_NAME!,
      ownerEmail: process.env.PROVISION_OWNER_EMAIL!,
      ownerPassword,
    });
    process.stdout.write(
      "provision: created organization " + result.organizationId +
      ", outlet " + result.outletId + ", and owner " + result.ownerEmail + ".\n" +
      "provision: sign in at /login with the owner email and the password you entered.\n",
    );
  } catch (error) {
    if (error instanceof ZodError) {
      fail(1, "invalid configuration: " + error.issues.map((issue) => (issue.path.join(".") || "input") + ": " + issue.message).join("; "));
    }
    const err = error as { name?: string; message?: string; details?: { fieldErrors?: { password?: string[] } } };
    if (err.message === OWNER_EMAIL_IN_USE) fail(2, OWNER_EMAIL_IN_USE + "; nothing was created");
    if (err.message === ORGANIZATION_NAME_IN_USE || err.message === NOT_INITIALIZED) fail(2, err.message + "; nothing was created");
    if (err.name === "ValidationError") fail(1, "password rejected: " + (err.details?.fieldErrors?.password ?? [err.message]).join("; "));
    if (err.name?.startsWith("PrismaClient")) fail(3, "database error: " + (err.message?.split("\n").filter(Boolean).slice(-1)[0] ?? "unknown"));
    fail(3, "unexpected error: " + (err.message ?? String(error)));
  } finally {
    ownerPassword = "";
    await db.$disconnect();
  }
}

void main();
