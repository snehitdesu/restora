import { describe, it, expect } from "vitest";
import { z } from "zod";
import "@/server/zodConfig";
import { patchOf } from "@/server/zodPatch";

describe("zod v4 behaviour RESTORA relies on", () => {
  const create = z.object({ name: z.string().min(1), active: z.boolean().default(true), width: z.number().default(48) }).strict();

  it("an edit schema fills in no defaults: only the fields sent come back", () => {
    expect(patchOf(create).parse({ name: "Tea" })).toEqual({ name: "Tea" });
    expect(patchOf(create).parse({})).toEqual({});
    expect(patchOf(create).parse({ active: false })).toEqual({ active: false });
  });

  it("an edit schema keeps the create schema's checks and strictness", () => {
    expect(patchOf(create).safeParse({ name: "" }).success).toBe(false);
    expect(patchOf(create).safeParse({ outletId: "x" }).success).toBe(false);
  });

  it("the create schema still applies its defaults", () => {
    expect(create.parse({ name: "Tea" })).toEqual({ name: "Tea", active: true, width: 48 });
  });

  it("a missing field says Required, a schema's own message wins", () => {
    const r = z.object({ a: z.string(), b: z.string({ error: "Enter b" }) }).safeParse({});
    expect(r.success).toBe(false);
    expect(r.error!.flatten().fieldErrors).toEqual({ a: ["Required"], b: ["Enter b"] });
  });
});
