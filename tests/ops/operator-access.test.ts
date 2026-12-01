/** Support access to a restaurant's data: a stated reason, a permanent audit row, and a note to the owner. */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { operatorReason, recordOperatorAccess } from "@/server/ops/operatorAccess";
import { makeEnv, type Env } from "../domain/growthSupport";

let env: Env;
beforeAll(async () => {
  env = await makeEnv("OpAcc");
});

describe("operator access", () => {
  it("needs a real reason", () => {
    expect(operatorReason({})).toHaveProperty("error");
    expect(operatorReason({ OPERATOR_REASON: "fix" })).toHaveProperty("error");
    expect(operatorReason({ OPERATOR_REASON: "  Owner asked by phone to import guests  " })).toEqual({ reason: "Owner asked by phone to import guests" });
  });

  it("leaves an audit row with the tool and reason (never data) and tells the owner", async () => {
    await recordOperatorAccess(prisma, env.orgId, { tool: "import-customers", reason: "Owner asked by phone to import guests", writes: true });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: env.orgId, action: "OPERATOR_ACCESS" } });
    expect(JSON.parse(audit.after ?? "{}")).toEqual({ tool: "import-customers", reason: "Owner asked by phone to import guests", writes: true });
    const note = await prisma.notification.findFirstOrThrow({ where: { organizationId: env.orgId, type: "SUPPORT_ACCESS" } });
    expect(note.title).toBe("RESTORA support changed data in your workspace");
  });
});
