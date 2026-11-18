/**
 * V6 work item 3b: kitchen-ticket grouping and readability, pure (no database). Rules:
 * docs/v6/KOT_PRINTING_INTELLIGENCE_SPECIFICATION.md §3 (grouping), §4 (rounds), §5 (void / reprint), §6 (layout), §7.
 * The database behaviour (rounds, VOID slips, reprints, split, merge) is in tests/db/kot-print.test.ts.
 */
import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import { groupKotLines, preparationKey, formatQty, roundLabel, type KotSourceLine } from "@/domain/kotPrint";
import { bytes, kotDoc, kotText, kotVoidDoc, paymentAckDoc, plain, receiptDoc, type Doc, type KotData } from "@/integrations/printer/escpos";
import { docToHtml } from "@/integrations/printer/html";
import { fixtureAck, fixtureBill, FIXTURE_TIME, FIXTURE_WIDTHS } from "../support/printFixtures";
import { kotItemList, kotItems, kotVoidList } from "../support/kotItems";

/** Item lines are double size when half the columns leave room for both quantities and a name (80 mm rolls). */
const itemsBigAt = (width: number) => Math.floor(width / 2) >= 20;

const line = (name: string, qty: number | string, extra: Partial<KotSourceLine> = {}): KotSourceLine => ({ name, qty, menuItemId: `m-${name}`, variantId: null, modifiers: [], notes: null, ...extra });
const ticket = (items: KotData["items"], extra: Partial<KotData> = {}): KotData => ({ number: 245, token: "T17", station: "KITCHEN", table: "12", channel: "DINE_IN", orderRef: "K3F9QZ", createdAt: "13/11/26, 7:42 pm", round: 1, earlierKots: [], items, ...extra });

/** Every line fits the paper: double-size lines take two columns per character. */
function expectFits(doc: Doc, width: number) {
  for (const l of doc.filter((x) => !x.raw)) expect((l.text ?? "").length * (l.big ? 2 : 1), `"${l.text}" on ${width}`).toBeLessThanOrEqual(width);
}

describe("grouping (§3)", () => {
  it("1. identical preparations in one ticket print once with the summed quantity, in first-appearance order", () => {
    const g = groupKotLines([line("Paneer Butter Masala", 2), line("Butter Naan", 1), line("Paneer Butter Masala", 3), line("Butter Naan", 2)]);
    expect(g.map((x) => [x.qty, x.name])).toEqual([["5", "Paneer Butter Masala"], ["3", "Butter Naan"]]);
    expect(g.map((x) => x.lines)).toEqual([2, 2]);
  });

  it("2. a different variant is a different preparation", () => {
    const g = groupKotLines([line("Biryani (Half)", 1, { menuItemId: "b", variantId: "half" }), line("Biryani (Full)", 1, { menuItemId: "b", variantId: "full" }), line("Biryani (Half)", 2, { menuItemId: "b", variantId: "half" })]);
    expect(g.map((x) => [x.qty, x.name])).toEqual([["3", "Biryani (Half)"], ["1", "Biryani (Full)"]]);
  });

  it("3. modifiers and add-ons must match as a multiset; their order does not matter", () => {
    const g = groupKotLines([
      line("Dosa", 1, { modifiers: ["Spice: Hot", "Add-ons: Ghee"] }),
      line("Dosa", 1, { modifiers: ["Add-ons: Ghee", "Spice: Hot"] }),
      line("Dosa", 1, { modifiers: ["Spice: Hot"] }),
      line("Dosa", 1, { modifiers: ["Spice: Hot", "Spice: Hot"] }),
      line("Dosa", 1),
    ]);
    expect(g.map((x) => [x.qty, x.modifiers.join("|")])).toEqual([["2", "Spice: Hot|Add-ons: Ghee"], ["1", "Spice: Hot"], ["1", "Spice: Hot|Spice: Hot"], ["1", ""]]);
  });

  it("4. a different preparation note stays separate; blank and missing notes are the same; spacing is normalised", () => {
    const g = groupKotLines([line("Chai", 1, { notes: "less sugar" }), line("Chai", 1, { notes: "  less   sugar " }), line("Chai", 1, { notes: "no sugar" }), line("Chai", 1, { notes: "" }), line("Chai", 1, { notes: null })]);
    expect(g.map((x) => [x.qty, x.notes])).toEqual([["2", "less sugar"], ["1", "no sugar"], ["2", null]]);
  });

  it("the same name from different menu items, or a renamed dish, never merges; open items group by name", () => {
    expect(groupKotLines([line("Special", 1, { menuItemId: "a" }), line("Special", 1, { menuItemId: "b" })])).toHaveLength(2);
    expect(groupKotLines([line("Lassi", 1, { menuItemId: "x" }), line("Sweet Lassi", 1, { menuItemId: "x" })])).toHaveLength(2);
    // Open items (no menu item) group by their exact printed name; only spacing is normalised (spec §3: "the exact name").
    expect(groupKotLines([line("Off-menu soup", 1, { menuItemId: null }), line(" Off-menu  soup", 2, { menuItemId: null })]).map((x) => x.qty)).toEqual(["3"]);
    expect(groupKotLines([line("Off-menu soup", 1, { menuItemId: null }), line("off-menu soup", 1, { menuItemId: null })])).toHaveLength(2);
    expect(preparationKey(line("A", 1))).toBe(preparationKey(line("A", 7)));
  });

  it("quantities are summed exactly (decimal), without trailing zeros", () => {
    expect(groupKotLines([line("Rice", "0.5"), line("Rice", "0.25"), line("Rice", "1")])[0].qty).toBe("1.75");
    expect(groupKotLines([line("Rice", "0.1"), line("Rice", "0.2")])[0].qty).toBe("0.3");
    expect(formatQty("2.0000")).toBe("2");
  });

  it("the input lines are not modified (grouping is a print view)", () => {
    const input = [line("Naan", 1), line("Naan", 2)];
    const copy = JSON.parse(JSON.stringify(input));
    groupKotLines(input);
    expect(input).toEqual(copy);
  });

  it("round labels: the first send is a new order, later ones are add-ons; unknown prints nothing", () => {
    expect(roundLabel(1)).toBe("NEW ORDER");
    expect(roundLabel(3)).toBe("ADD-ON: ROUND 3");
    expect(roundLabel(null)).toBeNull();
    expect(roundLabel(0)).toBeNull();
  });
});

describe("layout (§6)", () => {
  const items = groupKotLines([
    line("Paneer Butter Masala", 2, { modifiers: ["Spice: Medium", "Add-ons: Extra butter"], notes: "less oil" }),
    line("Butter Naan", 1),
    line("Paneer Butter Masala", 3, { modifiers: ["Add-ons: Extra butter", "Spice: Medium"], notes: "less oil" }),
    line("Butter Naan", 2),
  ]);

  for (const width of FIXTURE_WIDTHS) {
    it(`${width === 32 ? "11. 58 mm" : "12. 80 mm"} (${width} columns): every line fits, item lines bold (double size on 80 mm), grouped quantities on both ends of the line`, () => {
      const doc = kotDoc(ticket(items), width, {});
      expectFits(doc, width);
      const t = plain(doc);
      // Exactly the two grouped items, each "5(X) Paneer ... 5(X)": never the ungrouped 2 + 3 or 1 + 2.
      expect(kotItemList(t)).toEqual(["5 Paneer Butter Masala", "3 Butter Naan"]);
      const itemLines = doc.filter((l) => /^\S+\(X\) .*\(X\)$/.test(l.text ?? ""));
      expect(itemLines).toHaveLength(2);
      for (const l of itemLines) expect(l).toMatchObject({ bold: true, ...(itemsBigAt(width) ? { big: true } : {}) });
      if (!itemsBigAt(width)) for (const l of itemLines) expect(l.big).toBeFalsy();
      expect(t).toContain("+ Spice: Medium");
      expect(t).toContain("NOTE: less oil");
      expect(t).toMatch(/Items: 2\s+Qty: 8/);
      // A thin rule separates the two items.
      expect(doc.filter((l) => l.text === "-".repeat(width))).toHaveLength(1);
      // The Windows page carries the same lines at the roll's width.
      const html = docToHtml(doc, { paperWidthMm: width === 32 ? 58 : 80, chars: width, title: "KOT" });
      expect(html).toContain("5(X) Paneer");
    });
  }

  it("13. long item names wrap under the name, never cut, never into the right-hand quantity", () => {
    const name = "Hyderabadi Dum Biryani Special Family Pack With Extra Raita";
    for (const width of FIXTURE_WIDTHS) {
      const doc = kotDoc(ticket([{ name, qty: "12", modifiers: [], notes: null }]), width, {});
      expectFits(doc, width);
      const [item] = kotItems(plain(doc));
      expect(item).toMatchObject({ qty: "12", name });
      expect(item.lines[0].startsWith("12(X) ")).toBe(true);
      expect(item.lines[0].endsWith("12(X)")).toBe(true);
      expect(item.lines.length).toBeGreaterThan(1);
      for (const l of item.lines.slice(1)) {
        expect(l.startsWith("      ")).toBe(true); // hanging indent under the name
        expect(l).not.toContain("(X)"); // the right-hand quantity is on the first line only
      }
    }
  });

  it("13b. a single word longer than the line is split across lines, and both quantities stay on the first line", () => {
    const doc = kotDoc(ticket([{ name: "Supercalifragilisticexpialidocious", qty: 1, modifiers: [], notes: null }]), 32, {});
    expectFits(doc, 32);
    const t = plain(doc).split("\n");
    const i = t.findIndex((l) => l.startsWith("1(X) "));
    expect(t[i]).toMatch(/^1\(X\) Super.*1\(X\)$/);
    expect(t[i].slice(5, -4).trim() + t[i + 1].trim()).toBe("Supercalifragilisticexpialidocious");
  });

  it("13c. a first word that fits whole on the next line is moved there, not split; the quantities still bracket the first line", () => {
    for (const width of FIXTURE_WIDTHS) {
      const doc = kotVoidDoc(ticket([{ name: "Crunchy Chicken (3 Pc)", qty: "12", modifiers: [], notes: null }]), width, { cancelledAt: "13/11/26, 7:50 pm" });
      expectFits(doc, width);
      const [item] = kotItems(plain(doc));
      expect(item).toMatchObject({ qty: "12", void: true, name: "Crunchy Chicken (3 Pc)" });
      for (const l of item.lines) expect(l).not.toMatch(/Crunch$|^\s+y /);
    }
  });

  it("13d. the Coders' Cafe ticket of 2026-11-18 on the TM-T88V (80 mm, 42 columns): each item reads 'N(X) name ... N(X)'", () => {
    const doc = kotDoc(
      ticket([
        { name: "Crunchy Chicken (3 Pc)", qty: "3", modifiers: [], notes: null },
        { name: "Spicy Grilled Chicken", qty: "1", modifiers: [], notes: null },
        { name: "Chicken Strips (3 Pc)", qty: "1", modifiers: [], notes: null },
      ], { table: null, channel: "TAKEAWAY", token: "10" }),
      42,
      {},
    );
    expectFits(doc, 42);
    const t = plain(doc);
    expect(kotItemList(t)).toEqual(["3 Crunchy Chicken (3 Pc)", "1 Spicy Grilled Chicken", "1 Chicken Strips (3 Pc)"]);
    expect(t.split("\n")).toContain("3(X) Crunchy     3(X)");
    expect(t).toMatch(/Items: 3\s+Qty: 5/);
  });

  it("13e. a kitchen ticket carries no prices, rates or amounts: only quantities", () => {
    const t = plain(kotDoc(ticket(items), 42, {}));
    expect(t).not.toMatch(/Rs\.?\s*\d|₹|\d+\.\d{2}\b|TOTAL|Subtotal|Tax/i);
  });

  it("14. long notes and modifiers wrap with an indent and lose nothing", () => {
    const notes = "allergy to peanuts and cashews, cook in a separate pan, no garnish, serve after the starters are cleared";
    for (const width of FIXTURE_WIDTHS) {
      const doc = kotDoc(ticket([{ name: "Veg Pulao", qty: 1, modifiers: ["Add-ons: Extra raita on the side in a separate bowl"], notes }]), width, {});
      expectFits(doc, width);
      const noteLines = doc.slice(doc.findIndex((l) => (l.text ?? "").includes("NOTE:")));
      const text = noteLines.map((l) => (l.text ?? "").trim()).join(" ");
      expect(text).toContain(`NOTE: ${notes}`);
      for (const l of noteLines.filter((x) => x.text?.trim() && !/^[=]+$/.test(x.text) && !/^Items:/.test(x.text))) {
        expect(l.text!.startsWith("    ")).toBe(true);
        expect(l.bold).toBe(true);
      }
      expect(plain(doc).replace(/\s+/g, " ")).toContain("+ Add-ons: Extra raita on the side in a separate bowl");
    }
  });

  it("15. special characters: accents fold, unprintable scripts become ? (not blank), ESC/POS bytes stay 7-bit; HTML is escaped", () => {
    expect(kotText("Crème brûlée ₹50")).toBe("Creme brulee Rs.50");
    expect(kotText("पनीर टिक्का")).toBe("? ?");
    expect(kotText("Paneer (పనీర్)")).toBe("Paneer (?)");
    const doc = kotDoc(ticket([{ name: "पनीर टिक्का", qty: 1, modifiers: ["Spice: तीखा"], notes: "<no onion> & \"ghee\"" }]), 32, {});
    const b = bytes(doc);
    expect([...b].every((x) => x < 0x80)).toBe(true);
    const t = plain(doc);
    expect(kotItemList(t)).toEqual(["1 ? ?"]);
    expect(t).toContain("+ Spice: ?");
    const html = docToHtml(doc, { paperWidthMm: 58, chars: 32, title: "KOT" });
    expect(html).toContain("&lt;no onion&gt; &amp; &quot;ghee&quot;");
    expect(html).not.toContain("<no onion>");
  });

  it("16. the quantity is first AND last on the item's first line at every width (never wrapped away or clipped); double size on 80 mm", () => {
    for (const width of FIXTURE_WIDTHS) {
      for (const q of ["1", "12", "1.5", "100"]) {
        const doc = kotDoc(ticket([{ name: "Masala Dosa Extra Crisp Family Size", qty: q, modifiers: [], notes: null }]), width, {});
        expectFits(doc, width);
        const first = doc.find((l) => (l.text ?? "").startsWith(`${q}(X) `));
        expect(first, `qty ${q} on ${width}`).toBeTruthy();
        expect(first!.text!.endsWith(`${q}(X)`), `right-hand qty ${q} on ${width}`).toBe(true);
        expect(Boolean(first!.big)).toBe(itemsBigAt(width));
        expect(first!.text!.length * (first!.big ? 2 : 1)).toBeLessThanOrEqual(width);
      }
    }
  });

  it("17. token, table, KOT number, order reference and station are on the ticket, the identifiers double size and bold", () => {
    const doc = kotDoc(ticket([{ name: "Chai", qty: 1, modifiers: [], notes: null }]), 32, {});
    const t = plain(doc);
    for (const s of ["TOKEN T17", "Table 12", "KOT 245", "#K3F9QZ", "KITCHEN", "NEW ORDER", "Sent 13/11/26, 7:42 pm"]) expect(t).toContain(s);
    expect(doc.find((l) => l.text === "TOKEN T17")).toMatchObject({ big: true, bold: true });
    expect(doc.find((l) => l.text === "Table 12")).toMatchObject({ big: true, bold: true });
    expect(doc.find((l) => (l.text ?? "").startsWith("KOT 245"))).toMatchObject({ bold: true });
    // No table: the channel, double size.
    const takeaway = kotDoc(ticket([{ name: "Chai", qty: 1, modifiers: [], notes: null }], { table: null, channel: "TAKEAWAY", token: null }), 32, {});
    expect(takeaway.find((l) => l.text === "TAKEAWAY")).toMatchObject({ big: true, bold: true });
    expect(plain(takeaway)).not.toContain("TOKEN");
  });

  it("5. an add-on round is marked and names the earlier tickets; the first round says NEW ORDER", () => {
    const add = plain(kotDoc(ticket([{ name: "Chai", qty: 2, modifiers: [], notes: null }], { round: 2, earlierKots: [241] }), 32, {}));
    expect(add).toContain("ADD-ON: ROUND 2");
    expect(add).toContain("Earlier KOT: 241");
    expect(add).not.toContain("NEW ORDER");
    expect(plain(kotDoc(ticket([{ name: "Chai", qty: 2, modifiers: [], notes: null }], { round: null }), 32, {}))).not.toMatch(/NEW ORDER|ADD-ON/);
  });

  it("8. a reprint is marked at the top with the reprint time; its lines and quantities are the original ticket's", () => {
    const items2 = [{ name: "Chai", qty: "2", modifiers: [], notes: null }];
    const first = kotDoc(ticket(items2), 42, {});
    const again = kotDoc(ticket(items2), 42, { reprint: true, reprintedAt: "13/11/26, 8:05 pm" });
    expect(again[0]).toMatchObject({ text: "*** REPRINT ***", bold: true });
    expect(plain(again)).toContain("Reprinted 13/11/26, 8:05 pm");
    expect(plain(again)).toContain("Sent 13/11/26, 7:42 pm");
    const body = (d: Doc) => plain(d).slice(plain(d).indexOf("KOT 245"));
    expect(body(again)).toBe(body(first));
  });

  it("6. the VOID slip: marked VOID, same identifiers, every voided line with its quantity, DO NOT PREPARE; fits 32 / 42 / 48", () => {
    for (const width of FIXTURE_WIDTHS) {
      const doc = kotVoidDoc(ticket(items), width, { cancelledAt: "13/11/26, 7:50 pm" });
      expectFits(doc, width);
      const t = plain(doc);
      expect(doc[0]).toMatchObject({ text: "*** VOID ***", big: true, bold: true });
      for (const s of ["TOKEN T17", "Table 12", "KOT 245", "#K3F9QZ", "Cancelled 13/11/26, 7:50 pm", "DO NOT PREPARE"]) expect(t).toContain(s);
      expect(kotVoidList(t)).toEqual(["5 Paneer Butter Masala", "3 Butter Naan"]);
    }
  });
});

describe("customer documents are unchanged (§E: KOT work never reaches receipts, bills or payment acknowledgments)", () => {
  // SHA-256 of the ESC/POS bytes produced by the template BEFORE work item 3b (src/integrations/printer/escpos.ts at
  // 955eff3) for the fixtures in tests/support/printFixtures.ts.
  const GOLDEN: Record<string, string> = {
    "receipt-32": "5b5b86f16d94c1971f05a3a56a98e60b9df26b7d7252dd6aa8d3326ce5971547",
    "receipt-reprint-32": "21e6aadf7f816bee3ae436d99f12b75a0dbeb27ee0ba50611592722549d6ac2c",
    "bill-32": "812a2abe30ed93f4b0171223a957370dec9d4e3439193afc8b4685a852b6d3f0",
    "ack-32": "df29e0681ea94b2374e93b84c41056de18c9aec5a2e6a71d040ab24a4a96c870",
    "receipt-42": "9b265b1ae0f0abee4bf0fc24ef2c4fdd1615030b5fd29c0560498ca59df93917",
    "receipt-reprint-42": "94d10797725c56739815f941f2563d1e41565c2d76bfb645e383b89ca47faaae",
    "bill-42": "eb6b767bd86d6cab7339fc213c598cc8cee9180305d50ce61ed25b4af0504c8f",
    "ack-42": "7f71c8fb217baad69cf97fc826177df3613f9c7590040424ec6d07b4e0d029cb",
    "receipt-48": "203f8a2cec2cbfb92a12ef67348464595a2ea55b97918f9fa60bb6977a0ff4c9",
    "receipt-reprint-48": "f161d3756d3b3d6b2c5add704ea81258dba57667fceade9d75d11d2c24bd0200",
    "bill-48": "87a037b79db72d68545c5fb5c81add35c3e070f82fe1c151f57eccca68a3a252",
    "ack-48": "a8e75b3b95cc656a9b4bca165af8d56f047b05e1554c7b6be5ce1df8c31f54e4",
  };
  const h = (b: Buffer) => createHash("sha256").update(b).digest("hex");

  for (const w of FIXTURE_WIDTHS) {
    it(`receipt, reprinted receipt, bill and payment acknowledgment at ${w} columns are byte-identical to the pre-3b output`, () => {
      expect(h(bytes(receiptDoc(fixtureBill("RECEIPT"), w, { timeLabel: FIXTURE_TIME })))).toBe(GOLDEN[`receipt-${w}`]);
      expect(h(bytes(receiptDoc(fixtureBill("RECEIPT"), w, { reprint: true, timeLabel: FIXTURE_TIME })))).toBe(GOLDEN[`receipt-reprint-${w}`]);
      expect(h(bytes(receiptDoc(fixtureBill("BILL"), w, { timeLabel: FIXTURE_TIME })))).toBe(GOLDEN[`bill-${w}`]);
      expect(h(bytes(paymentAckDoc(fixtureAck(), w, { timeLabel: FIXTURE_TIME })))).toBe(GOLDEN[`ack-${w}`]);
    });
  }

  it("receipts keep listing every order line as charged (no KOT grouping) and drop unprintable scripts as before", () => {
    const t = plain(receiptDoc(fixtureBill("RECEIPT"), 48, { timeLabel: FIXTURE_TIME }));
    expect(t).toContain("Butter Naan");
    expect(t).not.toContain("?");
  });
});

describe("darker kitchen tickets on ESC/POS printers", () => {
  const STRIKE_ON = Buffer.from([0x1b, 0x47, 0x01]);
  const STRIKE_OFF = Buffer.from([0x1b, 0x47, 0x00]);

  it("a KOT sent with doubleStrike starts double-strike right after ESC @ and switches it off before the cut", () => {
    const b = bytes(kotDoc(ticket(groupKotLines([line("Paneer Butter Masala", 5)])), 48, {}), { doubleStrike: true });
    expect(b.subarray(0, 5)).toEqual(Buffer.from([0x1b, 0x40, 0x1b, 0x47, 0x01]));
    expect(b.indexOf(Buffer.from("5(X) Paneer"))).toBeGreaterThan(0);
    expect(b.indexOf(STRIKE_OFF)).toBeGreaterThan(b.indexOf(Buffer.from("5(X) Paneer")));
    expect(b.indexOf(STRIKE_OFF)).toBeLessThan(b.indexOf(Buffer.from([0x1d, 0x56, 0x42, 0x00])));
    expect(kotItemList(plain(kotDoc(ticket(groupKotLines([line("Paneer Butter Masala", 5)])), 48, {})))).toEqual(["5 Paneer Butter Masala"]);
  });

  it("without the option (receipts, bills, acknowledgments, test pages) no double-strike byte is sent", () => {
    for (const w of FIXTURE_WIDTHS) {
      const b = bytes(receiptDoc(fixtureBill("RECEIPT"), w, { timeLabel: FIXTURE_TIME }));
      expect(b.indexOf(STRIKE_ON)).toBe(-1);
      expect(b.indexOf(STRIKE_OFF)).toBe(-1);
    }
  });

  it("the VOID slip is bold on every line too", () => {
    const doc = kotVoidDoc(ticket(groupKotLines([line("Paneer Butter Masala", 5, { modifiers: ["Less spicy"] })])), 48, { cancelledAt: "13/11/26, 7:50 pm" });
    for (const l of doc.filter((x) => !x.raw)) expect(l.bold, `"${l.text}"`).toBe(true);
  });
});
