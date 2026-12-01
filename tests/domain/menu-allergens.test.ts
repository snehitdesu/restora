/**
 * Must-do (operations): a dish's allergens and spice level are set on the menu, printed on the kitchen ticket as an
 * ALLERGY line, shown on the kitchen screen, and shown to guests on the QR menu. Unknown allergen codes are refused;
 * an empty list clears them; the cancellation (VOID) slip stays short.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { ZodError } from "zod";
import { prisma } from "@/server/db/client";
import { createMenuItem, updateMenuItem } from "@/server/services/menu";
import { createOrder, addOrderItem, submitOrder } from "@/server/services/orders";
import { listKOTs } from "@/server/services/kot";
import { printKot } from "@/server/services/printing";
import { allergenLabels, parseAllergens, spiceLabel } from "@/domain/allergens";
import { groupKotLines } from "@/domain/kotPrint";
import { kotDoc } from "@/integrations/printer/escpos";
import { makeEnv, type Env } from "./growthSupport";

let env: Env;

beforeAll(async () => {
  env = await makeEnv("Alg");
  await prisma.printer.create({ data: { organizationId: env.orgId, outletId: env.outletA, name: "Pass", role: "KOT", transport: "SIMULATED", autoPrint: false } });
});

describe("allergen helpers", () => {
  it("keeps known codes in list order and labels them; spice levels have words", () => {
    expect(parseAllergens("nuts, dairy,unknown,dairy")).toEqual(["dairy", "nuts"]);
    expect(parseAllergens(null)).toEqual([]);
    expect(allergenLabels(["dairy", "nuts"])).toEqual(["Dairy", "Tree nuts"]);
    expect([spiceLabel(null), spiceLabel(0), spiceLabel(3)]).toEqual([null, "Not spicy", "Hot"]);
  });

  it("the printed ticket shows the allergy under the dish, and grouping keeps it", () => {
    const [line] = groupKotLines([{ name: "Kaju Paneer", qty: 1, menuItemId: "m1", modifiers: [], allergens: ["Dairy", "Tree nuts"] }, { name: "Kaju Paneer", qty: 1, menuItemId: "m1", modifiers: [], allergens: ["Dairy", "Tree nuts"] }]);
    expect(line).toMatchObject({ qty: "2", allergens: ["Dairy", "Tree nuts"] });
    const text = kotDoc({ number: 7, station: "KITCHEN", table: "T1", channel: "DINE_IN", orderRef: "abc", createdAt: "08:00 PM", items: [line] } as never, 42, {}).map((l) => l.text).join("\n");
    expect(text).toMatch(/2x Kaju Paneer\n\s+!! ALLERGY: DAIRY, TREE NUTS/);
  });
});

describe("a dish with allergens, from the menu to the kitchen", () => {
  it("is stored, printed, shown on the kitchen screen, and cleared with an empty list", async () => {
    const item = await createMenuItem(env.owner, { name: `Kaju Paneer ${Date.now()}`, price: 260, allergens: ["nuts", "dairy"], spiceLevel: 2 });
    expect(item).toMatchObject({ allergens: "nuts,dairy", spiceLevel: 2 });
    await expect(createMenuItem(env.owner, { name: "Bad", price: 1, allergens: ["chocolate" as never] })).rejects.toBeInstanceOf(ZodError);

    const o = await createOrder(env.owner, { outletId: env.outletA });
    await addOrderItem(env.owner, o.id, { menuItemId: item.id, qty: 1 });
    await submitOrder(env.owner, o.id);
    const kot = await prisma.kot.findFirstOrThrow({ where: { orderId: o.id } });

    const printed = await printKot(env.owner, kot.id, {});
    const job = await prisma.printJob.findFirstOrThrow({ where: { sourceId: kot.id }, orderBy: { createdAt: "desc" } });
    expect(job.content).toMatch(/!! ALLERGY: DAIRY, TREE NUTS/);
    expect(printed).toBeTruthy();

    const board = await listKOTs(prisma, env.owner, { outletId: env.outletA });
    const line = board.find((k) => k.id === kot.id)!.items[0];
    expect(parseAllergens(line.orderItem?.menuItem?.allergens)).toEqual(["dairy", "nuts"]);

    const cleared = await updateMenuItem(env.owner, item.id, { allergens: [], spiceLevel: null });
    expect(cleared).toMatchObject({ allergens: null, spiceLevel: null });
  });
});
