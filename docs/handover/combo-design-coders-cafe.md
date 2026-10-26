# Coders' Cafe fried combos: how to sell them safely (design, 2026-10-26)

**Status: proposal for the owner. Nothing was built, imported or changed in the schema.** The release-safety phase
does not include schema changes; option B below needs its own review and approval.

## The five combos (owner's file, prices as supplied)

| Staging id | Supplied name | Price ₹ | Contents (as the name / plating text states them) |
|---|---|---|---|
| CC-001 | Epic Savings 9 pcs Fried | 299 | 9 pc bone-in fried chicken + garlic mayo dip |
| CC-002 | All Chicken Box (1 pc Hot & Crispy, 2 Peri Peri Strips, Cola) | 499 | 1 pc Hot & Crispy + 2 Peri Peri strips + cola 300 ml + dip |
| CC-003 | Chicken Popcorn + Fries Bucket (Large Popcorn + Med Fries) | 280 | Popcorn Chicken (Large) + Fries (Medium) + dip |
| CC-004 | Boneless Hot Crispy Meal for 2 (2 pc + Reg Popcorn + 2 Cola) | 380 | 2 boneless fillets + Popcorn Chicken (Regular) + 2 × cola 300 ml + 2 dips |
| CC-005 | 12 PCS MEGA FRIED | 599 | 12 pc bone-in fried chicken + 2 garlic mayo dips |

Two facts from the owner's file decide the design:

1. **Each combo already has its own ingredient-level recipe** (e.g. CC-002: marinated chicken, strips, egg wash,
   flour, oil, peri peri seasoning, garlic mayo, 300 ml cola). These quantities are **estimates, not chef-approved**.
2. **Cola is an ingredient, not a menu item.** The components are not all menu items, so a combo cannot simply be
   "these menu items at a discount".

## What RESTORA does today (verified in the source)

- No combo, bundle or parent/child order line exists (`prisma/schema.prisma`).
- A menu item can have one approved recipe; selling it deducts that recipe's ingredients exactly once, only when the
  order is settled (`orderConsumption.explodeOrderLine`, idempotent per order line; `tests/domain/flows.test.ts`,
  `tests/qa/restaurant-day.test.ts`).
- A KOT line shows the item name, quantity, modifiers and notes; each item routes to one station (`MenuItem.station`,
  default `KITCHEN`).
- A modifier option can add a price and deduct one material; it cannot replace part of a recipe.

## Option A (recommended for launch): one menu item per combo, with its own approved recipe

| Requirement | Met? | How / limit |
|---|---|---|
| Sold as one menu choice | **Yes** | One item, one price |
| Components and quantities represented | **Yes, as ingredients** | The combo's recipe lists what is actually used; the KOT prints the combo name (keep the contents in the name, as supplied) |
| Only owner-approved substitutions | **Partly** | A zero-price required option ("Drink: Cola / Lime soda") tells the kitchen, but stock is still deducted for cola. Allow **no** substitutions at launch, or accept the small stock difference and correct it at the weekly count |
| Correct KOTs | **Yes, for one printer / one station** | One KOT line on the combo's station. A separate bar ticket for the cola is **not** possible |
| Stock deducted once, for what was used | **Yes** | The combo's recipe, once per sold combo, at settlement |
| No double deduction when components also sell alone | **Yes** | "Popcorn Chicken (Large)" sold alone uses its own recipe; the combo uses the combo's recipe. They never add up |
| Billing, tax, discount | **Yes** | One bill line at the combo's GST rate (one rate per item; the owner / accountant confirms the rate); order discounts work as for any item |
| Cancellations / refunds auditable | **Yes** | Same rules as any item: kitchen void + manager approval, refund with reason, all audited |

**Work needed (data only, no code):** the chef approves the five combo recipes (`chef-dish-recipes.csv`, rows CC-001
to CC-005); the owner confirms names, prices, GST and "no substitutions"; then they are imported with the rest of the
menu. The four seeded combos already exist as flat items without a recipe; CC-005 is missing.

**Until the recipes are approved:** combos sell at their price and deduct **no** stock; the weekly stock count
corrects it (this is today's behaviour, documented in the RC.3 record).

## Option B (after launch, only if needed): a real combo model

Build only if the café needs substitutions that change stock, or a separate bar ticket for combo drinks.

- `Combo` = menu item + component lines (menu item / variant / quantity) + allowed substitution groups.
- The order stores the combo as a parent line with child lines; the KOT prints children per station under the parent
  name; stock uses each child's recipe; tax and discount are apportioned to the children by list price so the bill
  adds up to the paisa; a refund of the combo refunds the combo price; voiding one child follows the kitchen-void rules.
- Effort: a schema migration, order / KOT / printing / consumption / reporting changes and their tests. That is a
  feature release of its own, not a patch.
- Acceptance before release: priced once; children on the right station tickets; stock per component once; GST total
  equal to the bill; refund equals the combo price; double-tap and restart produce no duplicates.

## Decision for the owner

- [ ] Option A for launch, no substitutions (recommended) · [ ] Option A with "notes only" substitutions · [ ] wait for B
- [ ] Combo names as printed on the KOT: supplied names (with contents) / short names
- [ ] Chef approves the five combo recipes (date, name)
