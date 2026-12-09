/**
 * Post-commit integration hooks (printing, messages, drawer kick) run after a
 * request has returned. Let them finish after every test, before a file's
 * afterAll disconnects Prisma — so no work spills into the next test file.
 * The PostgreSQL KOT counter pool (services/counters.ts) is closed after each file.
 */
import "@/server/zodConfig";
import { afterAll, afterEach } from "vitest";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { disconnectCounterDb } from "@/server/services/counters";

afterEach(async () => {
  await settleAfterCommit();
});

afterAll(async () => {
  await disconnectCounterDb();
});
