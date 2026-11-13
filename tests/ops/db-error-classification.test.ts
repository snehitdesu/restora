/**
 * OBS-V6-01: the database client's error events are classified so that only real errors are counted as
 * restora_db_errors_total. The commit-time message below is the one observed in the PostgreSQL runs of 2026-11-14
 * (concurrent KOT round-sends, all retried successfully by runInTx).
 */
import { describe, it, expect } from "vitest";
import { classifyDbClientError } from "@/server/db/client";

describe("classifyDbClientError (OBS-V6-01)", () => {
  it("a refused commit of an interactive transaction is not a database error (the caller decides)", () => {
    expect(classifyDbClientError("transaction failed to commit", "query_core::interactive_transactions::transaction")).toBe("commit");
  });
  it("serialization conflicts and unique-constraint races keep their own classes", () => {
    expect(classifyDbClientError("Transaction failed due to a write conflict or a deadlock. Please retry your transaction")).toBe("serialization");
    expect(classifyDbClientError('ERROR: could not serialize access due to read/write dependencies among transactions')).toBe("serialization");
    expect(classifyDbClientError("Unique constraint failed on the fields: (`dedupeKey`)")).toBe("constraint");
  });
  it("real failures stay errors, including commit text from another target or with more detail", () => {
    expect(classifyDbClientError("ConnectorError ... code: \"P0001\" kitchen dispatch failed", "kot.create")).toBe("error");
    expect(classifyDbClientError("numeric field overflow (22003)", "inventoryLedger.create")).toBe("error");
    expect(classifyDbClientError("transaction failed to commit", "order.update")).toBe("error");
    expect(classifyDbClientError("transaction failed to commit: connection reset", "query_core::interactive_transactions::transaction")).toBe("error");
  });
});
