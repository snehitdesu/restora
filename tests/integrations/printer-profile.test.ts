/**
 * V6 work item 3c: printer-aware printing for 58 mm and 80 mm rolls, pure (no database).
 * docs/v6/KOT_PRINTING_INTELLIGENCE_SPECIFICATION.md §8. Every document kind is laid out for the printer it goes to;
 * nothing exceeds the profile's characters per line (double-size lines take two columns per character); the Windows
 * page is sized from the same profile. Receipts / bills / payment acknowledgments stay byte-identical to the pre-3b
 * output: their golden hashes are in tests/integrations/kot-print.test.ts. The database side (one ticket to a 58 mm and
 * an 80 mm printer, station routing, settings validation) is in tests/db/printer-profile.test.ts.
 */
import { describe, it, expect } from "vitest";
import { kotDoc, kotVoidDoc, paymentAckDoc, plain, receiptDoc, testDoc, type Doc, type KotData } from "@/integrations/printer/escpos";
import { docToHtml, KITCHEN_INSET_MM, PRINTABLE_MM } from "@/integrations/printer/html";
import { CHARS_RANGE, kotColumns, paperForChars, printerProfile, widthProblem } from "@/integrations/printer/profile";
import { groupKotLines } from "@/domain/kotPrint";
import { fixtureAck, fixtureBill, FIXTURE_TIME } from "../support/printFixtures";

import { kotItemList } from "../support/kotItems";

/** The profiles RESTORA supports: 58 mm Font A, 80 mm at 42 and 48 characters. */
const PROFILES = [
  { paperWidthMm: 58, width: 32 },
  { paperWidthMm: 80, width: 42 },
  { paperWidthMm: 80, width: 48 },
] as const;

function expectFits(doc: Doc, width: number, what: string) {
  for (const l of doc.filter((x) => !x.raw)) expect((l.text ?? "").length * (l.big ? 2 : 1), `${what}: "${l.text}" on ${width}`).toBeLessThanOrEqual(width);
}

const ticket = (extra: Partial<KotData> = {}): KotData => ({
  number: 1245, token: "T117", station: "KITCHEN", table: "Terrace 12", channel: "DINE_IN", orderRef: "K3F9QZ", createdAt: "13/11/26, 7:42 pm", round: 2, earlierKots: [1201, 1222],
  items: groupKotLines([
    { name: "Hyderabadi Dum Biryani Special Family Pack With Extra Raita", qty: 12, menuItemId: "m1", variantId: "v1", modifiers: ["Spice: Andhra extra hot", "Add-ons: Boiled egg, Mirchi ka salan"], notes: "pack the raita separately; no onion in one portion please" },
    { name: "Butter Naan", qty: "2.5", menuItemId: "m2", variantId: null, modifiers: [], notes: null },
  ]),
  ...extra,
});

describe("printer profile (§8.1)", () => {
  it("each roll accepts only the characters per line it can carry", () => {
    expect(CHARS_RANGE).toEqual({ 58: { min: 24, max: 42 }, 80: { min: 32, max: 64 } });
    for (const p of PROFILES) expect(widthProblem(p.paperWidthMm, p.width)).toBeNull();
    expect(widthProblem(58, 42)).toBeNull(); // Font B on 58 mm
    expect(widthProblem(80, 64)).toBeNull(); // Font B on 80 mm
    expect(widthProblem(58, 48)).toMatch(/58 mm roll prints 24–42/);
    expect(widthProblem(58, 23)).toMatch(/58 mm/);
    expect(widthProblem(80, 24)).toMatch(/80 mm roll prints 32–64/);
    expect(widthProblem(80, 65)).toMatch(/80 mm/);
    expect(widthProblem(80, 42.5)).not.toBeNull();
  });

  it("the profile comes from the stored printer; double size on kitchen tickets is on unless switched off", () => {
    expect(printerProfile({ paperWidthMm: 58, width: 32 })).toEqual({ paperWidthMm: 58, chars: 32, printableMm: 48, kotDoubleSize: true });
    expect(printerProfile({ paperWidthMm: 80, width: 48, kotDoubleSize: false })).toEqual({ paperWidthMm: 80, chars: 48, printableMm: 72, kotDoubleSize: false });
    expect(paperForChars(32)).toBe(58);
    expect(paperForChars(42)).toBe(80);
  });
});

describe("every document fits its printer (§8.2)", () => {
  for (const p of PROFILES) {
    const w = p.width;
    it(`${p.paperWidthMm} mm / ${w} characters: receipt, bill, reprint, payment acknowledgment, KOT (double size and normal), VOID slip and test page`, () => {
      expectFits(receiptDoc(fixtureBill("RECEIPT"), w, { at: { date: "19/11/2026", time: "08:40 PM" } }), w, "receipt");
      expectFits(receiptDoc(fixtureBill("RECEIPT"), w, { reprint: true, at: { date: "19/11/2026", time: "08:40 PM" } }), w, "reprinted receipt");
      expectFits(receiptDoc(fixtureBill("BILL"), w, { at: { date: "19/11/2026", time: "08:40 PM" } }), w, "bill");
      expectFits(paymentAckDoc(fixtureAck(), w, { timeLabel: FIXTURE_TIME }), w, "payment acknowledgment");
      expectFits(kotDoc(ticket(), w, {}), w, "KOT");
      expectFits(kotDoc(ticket(), w, { reprint: true, reprintedAt: "13/11/26, 8:01 pm" }), w, "KOT reprint");
      expectFits(kotDoc(ticket(), w, { doubleSize: false }), w, "KOT normal size");
      expectFits(kotVoidDoc(ticket(), w, { cancelledAt: "13/11/26, 7:50 pm" }), w, "VOID");
      expectFits(kotVoidDoc(ticket(), w, { cancelledAt: "13/11/26, 7:50 pm", doubleSize: false }), w, "VOID normal size");
      expectFits(testDoc("Kitchen pass printer TM-T82III on the first floor", w, "2026-11-14T08:00:00.000Z"), w, "test page");
    });
  }

  it("the test page wraps a long printer name and its closing sentence instead of running off a 58 mm roll", () => {
    const doc = testDoc("Kitchen pass printer TM-T82III on the first floor", 32, "2026-11-14T08:00:00.000Z");
    const t = plain(doc);
    expect(t.replace(/\s+/g, " ")).toContain("Kitchen pass printer TM-T82III on the first floor");
    expect(t.replace(/\s+/g, " ")).toContain("If you can read this, printing works.");
    expect(doc.find((l) => /^0123456789/.test(l.text ?? ""))?.text).toHaveLength(32);
  });
});

describe("kitchen ticket double size is per printer (§8.1)", () => {
  it("off by default (Owner format): normal size and bold over the full width; Large print doubles item lines only; quantities and identifiers unchanged", () => {
    const big = kotDoc(ticket(), 42, { doubleSize: true });
    const normal = kotDoc(ticket(), 42, {});
    expect(kotDoc(ticket(), 42, { doubleSize: false })).toEqual(normal);
    // Item lines: large only with Large print (the TOKEN box is always large, as in the Owner's sample).
    const itemLine = (l: Doc[number]) => /^\d+(\.\d+)?x /.test(l.text ?? "");
    expect(big.some((l) => itemLine(l) && l.big)).toBe(true);
    expect(normal.some((l) => itemLine(l) && l.big)).toBe(false);
    const item = normal.find((l) => (l.text ?? "").startsWith("12x "))!;
    expect(item).toMatchObject({ bold: true });
    // Full width: the first item line carries more of the name than a 21-column double-size line can.
    expect(item.text!.length).toBeGreaterThan(21);
    const flat = (d: Doc) => plain(d).replace(/\s+/g, " ");
    // The quantity starts each item's first line; the name reads whole across its lines.
    for (const d of [normal, big]) expect(kotItemList(plain(d))).toEqual(["12 Hyderabadi Dum Biryani Special Family Pack With Extra Raita", "2.5 Butter Naan"]);
    for (const s of ["TOKEN T117", "TABLE TERRACE 12", "KOT #: 1245", "ADD-ON (round 2) - earlier KOT 1201, 1222"]) {
      expect(flat(normal)).toContain(s);
      expect(flat(big)).toContain(s);
    }
  });

  it("the VOID slip follows the same setting and still says DO NOT PREPARE", () => {
    const v = kotVoidDoc(ticket(), 42, { cancelledAt: "7:50 pm", doubleSize: false });
    expect(v.some((l) => /^VOID \d/.test(l.text ?? "") && l.big)).toBe(false);
    expect(plain(v)).toContain("*** VOID ***");
    expect(plain(v)).toContain("DO NOT PREPARE");
  });
});

describe("the Windows page is sized from the profile (§8.2)", () => {
  for (const p of PROFILES) {
    it(`${p.paperWidthMm} mm / ${p.width}: printable width, characters and font size agree`, () => {
      const prof = printerProfile(p);
      const html = docToHtml(kotDoc(ticket(), p.width, {}), { paperWidthMm: prof.paperWidthMm, chars: prof.chars, title: "KOT" });
      expect(html).toContain(`data-paper="${p.paperWidthMm}"`);
      expect(html).toContain(`data-chars="${p.width}"`);
      expect(html).toContain(`width:${prof.printableMm}mm`);
      const font = Number(/font-size:([\d.]+)mm/.exec(html)![1]);
      // Courier advances 0.6 em per character: `chars` characters fill the printable width.
      expect(font * 0.6 * p.width).toBeCloseTo(prof.printableMm, 1);
    });
  }

  it("the same ticket is laid out separately for a 58 mm and an 80 mm printer", () => {
    const narrow = kotDoc(ticket(), 32, { doubleSize: true });
    const wide = kotDoc(ticket(), 48, { doubleSize: true });
    expectFits(narrow, 32, "58 mm");
    expectFits(wide, 48, "80 mm");
    // Laid out per printer: with Large print on, 58 mm item lines stay normal size over 32 columns, 80 mm ones are
    // double size over 24.
    expect(plain(narrow)).not.toBe(plain(wide));
    expect(narrow.some((l) => /^\d+(\.\d+)?x /.test(l.text ?? "") && l.big)).toBe(false);
    expect(wide.some((l) => /^\d+(\.\d+)?x /.test(l.text ?? "") && l.big)).toBe(true);
    for (const d of [narrow, wide]) expect(kotItemList(plain(d))[0]).toBe("12 Hyderabadi Dum Biryani Special Family Pack With Extra Raita");
  });
});

describe("kitchen tickets on the Windows driver (Coders' Cafe TM-T88V, 2026-11-18: the left edge cut the quantity off)", () => {
  it("kitchen columns: at most 42 on an 80 mm roll (TM-T88V Font A) and 32 on 58 mm, never more than the printer is set to", () => {
    expect(kotColumns({ paperWidthMm: 80, width: 48 })).toBe(42);
    expect(kotColumns({ paperWidthMm: 80, width: 42 })).toBe(42);
    expect(kotColumns({ paperWidthMm: 80, width: 40 })).toBe(40);
    expect(kotColumns({ paperWidthMm: 58, width: 32 })).toBe(32);
    expect(kotColumns({ paperWidthMm: 58, width: 24 })).toBe(24);
  });

  for (const [paper, width, block] of [[80, 48, 68], [58, 32, 44]] as const) {
    it(`${paper} mm: the kitchen page is a centred ${block} mm block (printable width minus ${KITCHEN_INSET_MM} mm a side), font sized to its columns`, () => {
      const chars = kotColumns({ paperWidthMm: paper, width });
      const html = docToHtml(kotDoc(ticket(), chars, {}), { paperWidthMm: paper, chars, title: "KOT", dark: true, insetMm: KITCHEN_INSET_MM });
      expect(block).toBe(PRINTABLE_MM[paper] - 2 * KITCHEN_INSET_MM);
      expect(html).toContain(`data-block-mm="${block}"`);
      expect(html).toContain(`.t{width:${block}mm;margin:0 auto}`);
      expect(html).toContain('<div class="t">');
      const font = Number(/font-size:([\d.]+)mm/.exec(html)![1]);
      // Courier advances 0.6 em per character: `chars` characters fill the block, never the full printable width.
      expect(font * 0.6 * chars).toBeCloseTo(block, 1);
      expect(font * 0.6 * chars).toBeLessThan(PRINTABLE_MM[paper]);
    });
  }

  it("receipts, bills and test pages keep their page exactly: no inset, no centred block", () => {
    const doc = receiptDoc(fixtureBill("RECEIPT"), 48, { at: { date: "19/11/2026", time: "08:40 PM" } });
    const html = docToHtml(doc, { paperWidthMm: 80, chars: 48, title: "RESTORA receipt" });
    expect(html).toContain("body{width:72mm}");
    expect(html).not.toContain('class="t"');
    expect(html).not.toContain("data-block-mm");
  });
});
