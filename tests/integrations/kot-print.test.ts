/**
 * V6 work item 3b: kitchen-ticket grouping and readability, pure (no database). Rules:
 * docs/v6/KOT_PRINTING_INTELLIGENCE_SPECIFICATION.md §3 (grouping), §4 (rounds), §5 (void / reprint), §6 (layout), §7.
 * The database behaviour (rounds, VOID slips, reprints, split, merge) is in tests/db/kot-print.test.ts.
 */
import { describe, it, expect } from "vitest";
import { groupKotLines, preparationKey, formatQty, roundLabel, type KotSourceLine } from "@/domain/kotPrint";
import { bytes, kotDoc, kotText, kotVoidDoc, paymentAckDoc, plain, receiptDoc, type Doc, type KotData } from "@/integrations/printer/escpos";
import { docToHtml } from "@/integrations/printer/html";
import { fixtureAck, fixtureBill, FIXTURE_TIME, FIXTURE_WIDTHS } from "../support/printFixtures";
import { kotItemList, kotItems, kotVoidList } from "../support/kotItems";

/** Item lines are double size when half the columns leave room for both quantities and a name (80 mm rolls). */
const itemsBigAt = (width: number) => Math.floor(width / 2) >= 20;

const line = (name: string, qty: number | string, extra: Partial<KotSourceLine> = {}): KotSourceLine => ({ name, qty, menuItemId: `m-${name}`, variantId: null, modifiers: [], notes: null, ...extra });
const ticket = (items: KotData["items"], extra: Partial<KotData> = {}): KotData => ({ number: 245, token: "T17", station: "KITCHEN", table: "12", channel: "DINE_IN", orderRef: "K3F9QZ", createdAt: "07:42 PM", waiter: "Raj", round: 1, earlierKots: [], items, ...extra });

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

describe("layout (§6, Owner format 2026-11-19)", () => {
  const items = groupKotLines([
    line("Paneer Butter Masala", 2, { modifiers: ["Spice: Medium", "Add-ons: Extra butter"], notes: "less oil" }),
    line("Butter Naan", 1),
    line("Paneer Butter Masala", 3, { modifiers: ["Add-ons: Extra butter", "Spice: Medium"], notes: "less oil" }),
    line("Butter Naan", 2),
  ]);

  it("the Owner's sample, line for line (80 mm, 42 columns)", () => {
    const doc = kotDoc(
      ticket(
        [
          { name: "Paneer Butter Masala", qty: "1", modifiers: [], notes: null },
          { name: "Butter Naan", qty: "3", modifiers: [], notes: null },
          { name: "Jeera Rice", qty: "1", modifiers: [], notes: null },
          { name: "Gulab Jamun", qty: "1", modifiers: [], notes: null },
        ],
        { number: 118, table: "6", token: null, createdAt: "08:22 PM", waiter: "Raj", orderNote: "No onion in Paneer dish" },
      ),
      42,
      {},
    );
    expect(plain(doc).split("\n")).toEqual([
      "KITCHEN ORDER",
      "-".repeat(42),
      "KOT No: 118                       Table: 6",
      "Time: 08:22 PM                 Waiter: Raj",
      "-".repeat(42),
      "Paneer Butter Masala                    x1",
      "Butter Naan                             x3",
      "Jeera Rice                              x1",
      "Gulab Jamun                             x1",
      "-".repeat(42),
      "Note: No onion in Paneer dish",
      "-".repeat(42),
    ]);
    expect(doc[0]).toMatchObject({ center: true, bold: true });
    for (const l of doc) expect(l.bold, `"${l.text}"`).toBe(true);
  });

  for (const width of FIXTURE_WIDTHS) {
    it(`${width === 32 ? "11. 58 mm" : "12. 80 mm"} (${width} columns): every line fits, bold, normal size by default, grouped quantity ends the item line`, () => {
      const doc = kotDoc(ticket(items), width, {});
      expectFits(doc, width);
      const t = plain(doc);
      // Exactly the two grouped items: never the ungrouped 2 + 3 or 1 + 2.
      expect(kotItemList(t)).toEqual(["5 Paneer Butter Masala", "3 Butter Naan"]);
      const itemLines = doc.filter((l) => / x\d+$/.test(l.text ?? ""));
      expect(itemLines).toHaveLength(2);
      for (const l of itemLines) expect(l).toMatchObject({ bold: true });
      for (const l of doc) expect(l.big).toBeFalsy();
      expect(t).toContain("+ Spice: Medium");
      expect(t).toContain("Note: less oil");
      // The Windows page carries the same lines at the roll's width.
      const html = docToHtml(doc, { paperWidthMm: width === 32 ? 58 : 80, chars: width, title: "KOT" });
      expect(html).toContain("Paneer Butter Masala");
      expect(html).toContain("x5");
    });
  }

  it("13. long item names wrap under the name, never cut, never into the quantity", () => {
    const name = "Hyderabadi Dum Biryani Special Family Pack With Extra Raita";
    for (const width of FIXTURE_WIDTHS) {
      const doc = kotDoc(ticket([{ name, qty: "12", modifiers: [], notes: null }]), width, {});
      expectFits(doc, width);
      const [item] = kotItems(plain(doc));
      expect(item).toMatchObject({ qty: "12", name });
      expect(item.lines[0].endsWith(" x12")).toBe(true);
      expect(item.lines.length).toBeGreaterThan(1);
      for (const l of item.lines.slice(1)) expect(l).not.toMatch(/x12/); // the quantity is on the first line only
    }
  });

  it("13b. a single word longer than the line is split across lines, and the quantity stays on the first line", () => {
    const doc = kotDoc(ticket([{ name: "Supercalifragilisticexpialidocious", qty: 1, modifiers: [], notes: null }]), 32, {});
    expectFits(doc, 32);
    const [item] = kotItems(plain(doc));
    expect(item.lines[0]).toMatch(/^Super.* x1$/);
    expect(item.name.replace(/ /g, "")).toBe("Supercalifragilisticexpialidocious");
  });

  it("13c. a first word that fits whole on the next line is moved there, not split", () => {
    for (const width of FIXTURE_WIDTHS) {
      const doc = kotVoidDoc(ticket([{ name: "Crunchy Chicken (3 Pc)", qty: "12", modifiers: [], notes: null }]), width, { cancelledAt: "07:50 PM" });
      expectFits(doc, width);
      const [item] = kotItems(plain(doc));
      expect(item).toMatchObject({ qty: "12", void: true, name: "Crunchy Chicken (3 Pc)" });
      for (const l of item.lines) expect(l).not.toMatch(/Crunch$|^\s+y /);
    }
  });

  it("13d. the Coders' Cafe ticket on the TM-T88V (80 mm, 42 columns): every item reads 'name ... xN'", () => {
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
    expect(t.split("\n")).toContain("Crunchy Chicken (3 Pc)                  x3");
    expect(t).toMatch(/KOT No: 245\s+Token: 10/);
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
      const start = doc.findIndex((l) => (l.text ?? "").includes("Note:"));
      const noteLines = doc.slice(start, doc.findIndex((l, i) => i > start && /^-+$/.test(l.text ?? "")));
      expect(noteLines.map((l) => (l.text ?? "").trim()).join(" ")).toBe(`Note: ${notes}`);
      for (const l of noteLines) {
        expect(l.text!.startsWith("  ")).toBe(true);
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

  it("16. the quantity ends the item's first line at every width (never wrapped away); Large print doubles item lines on 80 mm only", () => {
    for (const width of FIXTURE_WIDTHS) {
      for (const q of ["1", "12", "1.5", "100"]) {
        for (const doubleSize of [false, true]) {
          const doc = kotDoc(ticket([{ name: "Masala Dosa Extra Crisp Family Size", qty: q, modifiers: [], notes: null }]), width, { doubleSize });
          expectFits(doc, width);
          const first = doc.find((l) => (l.text ?? "").endsWith(` x${q}`));
          expect(first, `qty ${q} on ${width}`).toBeTruthy();
          expect(Boolean(first!.big)).toBe(doubleSize && itemsBigAt(width));
        }
      }
    }
  });

  it("17. title, KOT number, table / token, time and waiter are on the ticket; the station names the title", () => {
    const doc = kotDoc(ticket([{ name: "Chai", qty: 1, modifiers: [], notes: null }]), 32, {});
    const t = plain(doc);
    for (const s of ["KITCHEN ORDER", "KOT No: 245", "Table: 12  Token: T17", "Time: 07:42 PM", "Waiter: Raj"]) expect(t).toContain(s);
    expect(plain(kotDoc(ticket([{ name: "Mojito", qty: 1, modifiers: [], notes: null }], { station: "BAR" }), 32, {}))).toContain("BAR ORDER");
    // No table and no token: the channel.
    const takeaway = plain(kotDoc(ticket([{ name: "Chai", qty: 1, modifiers: [], notes: null }], { table: null, channel: "TAKEAWAY", token: null }), 32, {}));
    expect(takeaway).toMatch(/KOT No: 245\s+Takeaway/);
    expect(takeaway).not.toContain("Token");
    // A long waiter name: the first name, on the time line.
    expect(plain(kotDoc(ticket([{ name: "Chai", qty: 1, modifiers: [], notes: null }], { waiter: "Prashanth Kumar Reddy" }), 42, {}))).toMatch(/Time: 07:42 PM\s+Waiter: Prashanth$/m);
    // No waiter (guest QR): no "Waiter" label.
    expect(plain(kotDoc(ticket([{ name: "Chai", qty: 1, modifiers: [], notes: null }], { waiter: null }), 42, {}))).not.toContain("Waiter");
  });

  it("5. an add-on round is marked and names the earlier tickets; a first round carries no marker", () => {
    const add = plain(kotDoc(ticket([{ name: "Chai", qty: 2, modifiers: [], notes: null }], { round: 2, earlierKots: [241] }), 32, {}));
    expect(add.replace(/\s+/g, " ")).toContain("ADD-ON (round 2) - earlier KOT 241"); // wraps on a 58 mm roll
    expect(plain(kotDoc(ticket([{ name: "Chai", qty: 2, modifiers: [], notes: null }]), 32, {}))).not.toMatch(/ADD-ON|NEW ORDER/);
    expect(plain(kotDoc(ticket([{ name: "Chai", qty: 2, modifiers: [], notes: null }], { round: null }), 32, {}))).not.toMatch(/ADD-ON|NEW ORDER/);
  });

  it("8. a reprint is marked at the top with the reprint time; its lines and quantities are the original ticket's", () => {
    const items2 = [{ name: "Chai", qty: "2", modifiers: [], notes: null }];
    const first = kotDoc(ticket(items2), 42, {});
    const again = kotDoc(ticket(items2), 42, { reprint: true, reprintedAt: "13/11/26, 8:05 pm" });
    expect(again[0]).toMatchObject({ text: "*** REPRINT ***", bold: true });
    expect(plain(again)).toContain("Reprinted 13/11/26, 8:05 pm");
    expect(plain(again)).toContain("Time: 07:42 PM");
    const body = (d: Doc) => plain(d).slice(plain(d).indexOf("KITCHEN ORDER"));
    expect(body(again)).toBe(body(first));
  });

  it("6. the VOID slip: marked VOID, same identifiers, every voided line with its quantity, DO NOT PREPARE; fits 32 / 42 / 48", () => {
    for (const width of FIXTURE_WIDTHS) {
      const doc = kotVoidDoc(ticket(items), width, { cancelledAt: "07:50 PM" });
      expectFits(doc, width);
      const t = plain(doc);
      expect(doc[0]).toMatchObject({ text: "*** VOID ***", bold: true });
      for (const s of ["KITCHEN ORDER", "KOT No: 245", "Table: 12", "Sent: 07:42 PM", "Cancelled: 07:50 PM", "DO NOT PREPARE"]) expect(t).toContain(s);
      expect(kotVoidList(t)).toEqual(["5 Paneer Butter Masala", "3 Butter Naan"]);
    }
  });
});

describe("customer documents (Owner format 2026-11-19)", () => {
  for (const w of FIXTURE_WIDTHS) {
    it(`receipt, reprint and bill at ${w} columns: every line fits; the totals and every order line are printed`, () => {
      for (const doc of [
        receiptDoc(fixtureBill("RECEIPT"), w, { at: { date: "19/11/2026", time: "08:40 PM" } }),
        receiptDoc(fixtureBill("RECEIPT"), w, { reprint: true, at: { date: "19/11/2026", time: "08:40 PM" } }),
        receiptDoc(fixtureBill("BILL"), w, { at: { date: "19/11/2026", time: "08:40 PM" } }),
      ]) {
        expectFits(doc, w);
        const t = plain(doc);
        expect(t).toMatch(/^Date: 19\/11\/2026\s+Time: 08:40 PM$/m);
        expect(t).toMatch(/^Subtotal\s+\d+\.\d{2}$/m);
        expect(t).toMatch(/^TOTAL\s+\d+\.\d{2}$/m);
      }
      expectFits(paymentAckDoc(fixtureAck(), w, { timeLabel: FIXTURE_TIME }), w);
    });
  }

  it("receipts keep listing every order line as charged (no KOT grouping); a name the printer cannot print is marked, never left blank", () => {
    const t = plain(receiptDoc(fixtureBill("RECEIPT"), 48, { at: { date: "19/11/2026", time: "08:40 PM" } }));
    expect(t).toContain("Butter Naan");
    expect(t).not.toContain("?");
    expect(t).toMatch(/^\(name not printable\)\s+1\.5\s+300\.00\s+440\.00$/m);
  });
});

describe("darker kitchen tickets on ESC/POS printers", () => {
  const STRIKE_ON = Buffer.from([0x1b, 0x47, 0x01]);
  const STRIKE_OFF = Buffer.from([0x1b, 0x47, 0x00]);

  it("a KOT sent with doubleStrike starts double-strike right after ESC @ and switches it off before the cut", () => {
    const b = bytes(kotDoc(ticket(groupKotLines([line("Paneer Butter Masala", 5)])), 48, {}), { doubleStrike: true });
    expect(b.subarray(0, 5)).toEqual(Buffer.from([0x1b, 0x40, 0x1b, 0x47, 0x01]));
    expect(b.indexOf(Buffer.from("Paneer Butter Masala"))).toBeGreaterThan(0);
    expect(b.indexOf(STRIKE_OFF)).toBeGreaterThan(b.indexOf(Buffer.from("Paneer Butter Masala")));
    expect(b.indexOf(STRIKE_OFF)).toBeLessThan(b.indexOf(Buffer.from([0x1d, 0x56, 0x42, 0x00])));
    expect(kotItemList(plain(kotDoc(ticket(groupKotLines([line("Paneer Butter Masala", 5)])), 48, {})))).toEqual(["5 Paneer Butter Masala"]);
  });

  it("without the option (receipts, bills, acknowledgments, test pages) no double-strike byte is sent", () => {
    for (const w of FIXTURE_WIDTHS) {
      const b = bytes(receiptDoc(fixtureBill("RECEIPT"), w, { at: { date: "19/11/2026", time: "08:40 PM" } }));
      expect(b.indexOf(STRIKE_ON)).toBe(-1);
      expect(b.indexOf(STRIKE_OFF)).toBe(-1);
    }
  });

  it("the VOID slip is bold on every line too", () => {
    const doc = kotVoidDoc(ticket(groupKotLines([line("Paneer Butter Masala", 5, { modifiers: ["Less spicy"] })])), 48, { cancelledAt: "07:50 PM" });
    for (const l of doc.filter((x) => !x.raw)) expect(l.bold, `"${l.text}"`).toBe(true);
  });
});
