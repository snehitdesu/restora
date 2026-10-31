import { describe, expect, it } from "vitest";
import { z } from "zod";
import { assertJsonBounds, MAX_JSON_ARRAY, MAX_JSON_DEPTH, MAX_JSON_NODES } from "@/server/api/jsonBounds";
import { ValidationError } from "@/server/db/scope";
import { PetpoojaPOSProvider } from "@/integrations/pos/petpooja";
import { normalizePOSOrder } from "@/server/services/pos";
import { handleEmailWebhook } from "@/server/services/messaging";

describe("JSON bounds before Zod 3 parse", () => {
  it("accepts a stock-count-sized array and a nested order line", () => {
    expect(() => assertJsonBounds({ entries: Array.from({ length: MAX_JSON_ARRAY }, (_, i) => ({ materialId: `m${i}`, physicalQty: 1 })) })).not.toThrow();
    expect(() => assertJsonBounds({ items: [{ modifiers: [{ name: "extra", priceDelta: 10 }] }] })).not.toThrow();
  });

  it("refuses an array longer than any request schema before Zod walks it", () => {
    const items = Array.from({ length: MAX_JSON_ARRAY + 1 }, () => ({}));
    expect(() => assertJsonBounds({ items })).toThrow(ValidationError);
    const schema = z.object({ items: z.array(z.object({ id: z.string() })).max(10) });
    expect(() => {
      assertJsonBounds({ items });
      schema.parse({ items });
    }).toThrow(ValidationError);
  });

  it("refuses nesting past the depth cap and a node explosion", () => {
    let deep: unknown = { ok: true };
    for (let i = 0; i < MAX_JSON_DEPTH + 2; i++) deep = { child: deep };
    expect(() => assertJsonBounds(deep)).toThrow(ValidationError);
    const wide = { rows: Array.from({ length: 2000 }, () => ({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, i: 9, j: 10, k: 11, l: 12, m: 13, n: 14, o: 15, p: 16, q: 17, r: 18, s: 19, t: 20, u: 21, v: 22, w: 23, x: 24 })) };
    expect(MAX_JSON_NODES).toBeLessThan(2000 * 26);
    expect(() => assertJsonBounds(wide)).toThrow(ValidationError);
  });

  it("stops Petpooja item mapping and the Resend parser before they walk an oversized array", async () => {
    const items = Array.from({ length: MAX_JSON_ARRAY + 1 }, () => ({ itemid: "1", name: "x", quantity: 1, price: 1 }));
    expect(() => normalizePOSOrder(new PetpoojaPOSProvider(), { OrderItem: items })).toThrow(ValidationError);
    const raw = JSON.stringify({ type: "email.delivered", data: { email_id: "e1", extra: items } });
    await expect(handleEmailWebhook({} as never, raw, {})).resolves.toEqual({ httpStatus: 400, status: "MALFORMED" });
  });
});
