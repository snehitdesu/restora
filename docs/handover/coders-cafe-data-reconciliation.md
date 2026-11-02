# Coders' Cafe data — source-to-RESTORA reconciliation (2026-11-02)

What RESTORA Desktop imports on first run (wizard option "Start with the Coders' Cafe menu", on by default) or, for a
restaurant whose menu is still empty, from Menu → "Import the Coders' Cafe data" (the same importer,
`src/server/services/codersCafeData.ts`; it previews the exact counts, refuses on any conflict with existing data and
reports every kind of record: created / updated / skipped / conflicts / failed), where every value comes from, and what
is still open. The older 64-item board transcription (`prisma/coders-cafe/menu.ts`) is used only by the demo / E2E seed.
Data files: `prisma/coders-cafe/source/coders_cafe_recipes.json` (the owner's file, unchanged, sha256 `4c6191aa…`)
and `prisma/coders-cafe/source/review.ts` (every correction and decision, each with its source).
Tests: `tests/db/coders-cafe-data.test.ts`, `tests/desktop/first-run-starter.test.ts`, `desktop/e2e/starter.spec.ts`.

## Sources

| Ref | Source | Content |
| --- | --- | --- |
| JSON | `Downloads/coders_cafe_recipes.json` (25 Oct 2026 prices) | 116 menu entries / 149 priced lines, 43 batch recipes, 120 ingredients with prices |
| PDF | `Downloads/DocScanner 01 Nov 2026 02-02 pm.pdf` | Printed recipe manual pages with the chef's OK / X / corrections, kitchen notebook pages |
| WA-BOARDS | `Downloads/WhatsApp Unknown 2026-11-01 at 2.10.41 PM` | Menu boards photographed 1 Nov 2026 |
| WA-MANUAL | `Downloads/WhatsApp Unknown 2026-11-01 at 2.10.46 PM` | Manual pages 32–43 with the chef's marks |
| WA-STOCK | `Downloads/WhatsApp Unknown 2026-11-01 at 2.25.36 PM` | Stock count sheets 31/10/26; Metro, Finest Traders and Hyperpure invoices |
| OWNER | Owner's instructions (1 Nov and 2 Nov 2026 sessions) | GST 5 % on top of prices; packaging rules for all orders; board hot-drink prices; X = "recipe needs changing" |

## Reconciliation

| Data category | Source | Expected | Imported | Verification |
| --- | --- | ---: | ---: | --- |
| Menu | JSON + OWNER (hot-drink prices from WA-BOARDS) | 149 priced lines, 16 categories | 149 items, 16 categories | Every price equals the JSON price, except Americano 140, Cappuccino 130, Flat White 90, Hot Chocolate 160 (board). A size is its own item ("Classic Fries (Medium)") so each keeps its exact component list. |
| GST | OWNER | 5 % on every item, added on top | 149 items at 5 % | 2 × Baked Potato Wedges (₹110) bills ₹231.00 (test). Org GSTIN not set (see open items). |
| Recipes — batch | JSON + PDF chef marks | 43 | 43 (18 approved, 25 draft) | Quantities and yields identical to the JSON except 6 chef substitutions (palm oil in 5 marinades/toppings, mozzarella for parmesan in meatballs). |
| Recipes — dishes | JSON + PDF / WA-MANUAL chef marks | 149 | 149 (25 approved, 124 draft) | Quantities identical to the JSON except the chef's strikes on 22 dishes (removed lines). 98 drafts are chef-OK and wait only for their batch recipes. |
| Ingredients | JSON (+ palm oil from the chef's corrections) | 120 + 1 | 121 | Plus 43 "prepared" output materials RESTORA needs for batch recipes (not stocked). |
| Packaging & consumables | OWNER rules; prices from Hyperpure challan | 8 materials; 2 tissues + 1 spoon + 1 fork per item, + 2 oregano + 2 chilli-flake sachets per pizza | 8 materials; on all 141 sellable items (not the 8 add-ons), sachets on the 28 pizza lines | Deducted with the dish (all order types). |
| Opening stock | WA-STOCK sheets 31/10/26 | rows with a unit and a clear ingredient | 11 materials | Posted once (replay-safe); rate = invoice price where known, else JSON price. |
| Suppliers | WA-STOCK invoices | 3 | 3 (PENDING owner approval) | GSTINs pass RESTORA's checksum. |
| Supplier prices | WA-STOCK invoices | exact per-unit prices | 11 vendor-material prices | Stored per base unit (2 decimals). |
| Tables | Existing Coders' Cafe setup | T01–T10 | 10 | Random QR tokens (QR ordering stays off in Desktop). |

## Chef review → approval

Only recipes the chef marked OK are approved (they deduct stock); a dish is approved only when every batch recipe it
uses is approved. Drafts carry their reason in the recipe notes; the chef approves them in **Recipes**.

- **Batch recipes still draft (25):** X — seasoned flour, cheese sauce, house burger sauce, loaded veg topping;
  unclear — arrabbiata ("replace by pizza sauce recipe sent on WhatsApp": not among the files), stuffed mushroom
  filling (two copies of page 9 marked differently), cooked rice ("VINEGAR" over struck salt, no quantity);
  not reviewed (pages 5, 6, 8 not photographed, or no mark) — egg wash, veg slurry, Manchurian batter, Cajun batter,
  Indo-Chinese sauce, makhani gravy, pizza dough, pizza sauce, alfredo, peri peri mayo, mint mayo, salsa, Greek
  vinaigrette, butter garlic wing sauce, creamy wing sauce, espresso shot, sugar syrup, chocolate sauce.
- **Most dishes waiting on them:** pizza dough and pizza sauce (26 lines each), egg wash (15), seasoned flour (14),
  cheese sauce and alfredo (9), arrabbiata (8). Approving those batch recipes approves most of the menu.
- **Dishes the chef did not clear (26 lines):** X — Affogato, Ice Chocolate, Each Chocochips, Caramel / Hazelnut /
  Vanilla; unclear — Epic Savings 9 pcs (to be "chicken strips", not specified), Paneer Wrap and the chicken wrap
  (cabbage partly struck), Pasta & Herb Chicken, Indian Barbecue Pizza (tandoori paneer struck "30 g", "54 g" left),
  Double Trouble ("GARLIC AD"), No Mercy (strike touches the chicken), Banana Mojito; no mark — Classic Veg Cheese
  Burger, Whipping Cream, Cheese Stuffed Mushroom, Chilli Cheese Nachos (R/M/L), Aglio Olio, Chicken/Veg Topping,
  add-ons 105–109.

## Opening stock (31/10/26)

Imported (11): chicken wings 28 kg, chicken boneless 87.5 kg, green chilli 1 kg, capsicum green 12 kg, bell pepper
15 kg (red 7 + yellow 8), carrot 5 kg, mushroom 8 kg, cabbage 5 kg, tomato ketchup 16 kg, Kashmiri chilli powder
1 kg, olive oil 3 L (₹278/L, Hyperpure).

Not imported: no unit written (tomato 20, onion 20, garlic 3.5, mayonnaise 8.5, oregano bulk 1.5); unclear writing
(lettuce "18 kg", baby corn "4 kg"); dairy and the sachets / dry-goods page (handwriting about one row off the
printed names); items not in the recipe file (beans, rosemary, chicken leg and thigh, peri peri marinades, nutmeg,
bay leaf and others); prepared sauces (batch recipes are not held as stock); sweet corn (fresh or frozen kernels?).
Enter these with **Inventory → Opening stock / Stock count** after checking the sheets.

## Open items for the owner

1. GSTIN and legal name for bills: `37BEIPM6097Q1ZF` is the buyer on every invoice, as "MKTC FOODS" (Metro, Finest
   Traders) and "Puzzle Bistro" (Hyperpure). Not set until confirmed. Until it is set, bills and printed receipts show
   the 5 % as "Tax 5%" with no GSTIN and no CGST / SGST split. Decision for the owner / accountant before the café
   bills customers: set the confirmed GSTIN and legal name (bills then show the GSTIN, CGST 2.5 % + SGST 2.5 %), or,
   if the café is not GST-registered, do not charge GST (menu tax rate 0 %). Meanwhile RESTORA keeps the 5 % as
   "tax without GSTIN (unclassified)": its own column in the tax summary, the ledger "Output tax - unclassified (no
   GSTIN)" in accounting exports (with a warning), a dashboard warning for the owner; direct Tally / Zoho sync waits
   until the accountant maps that ledger. It is never reported as CGST / SGST.
2. Parcel boxes, covers and tape: no price and no per-parcel quantity supplied (materials exist, not deducted).
3. Chilli-flake sachet and tissue unit prices (no invoice line with a per-unit price).
4. The replacement pizza-sauce and chicken-strips recipes "sent on WhatsApp" (not among the files).
5. Chef approval of the 25 batch recipes and the 26 uncleared dishes above.
6. Wings: the recipe file sells 5 / 9 / 12 pc; the earlier board transcription said 6 pc.
7. Fries: Finest Traders supplies 6 mm fries; the recipe file specifies 9 mm.
