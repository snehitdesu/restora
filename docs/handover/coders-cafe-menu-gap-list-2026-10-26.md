# Coders' Cafe menu: gap list against the seeded 64 items (2026-10-26)

**Status: analysis only.** Nothing was imported, seeded or changed. No production, installed-app or live-database data was
read or written. This list is for a later, owner-approved import.

Source compared: `C:\Users\ADMIN\Downloads\coders_cafe_recipes.json` (identical to `coders_cafe_recipes (1).json`; the
matching `Coders_Cafe_Recipe_Costing.xlsx` is byte-identical to its "(1)" copy), file dated 2026-10-26 00:59,
`meta.prices_as_of` 2026-10-25. Its `menu` array has **116 numbered entries** (`sno` 1-116) in 16 categories.
Seeded menu: `prisma/coders-cafe/menu.ts` (64 items + the "Pizza Add-ons" modifier group, 2 options).
Full row-by-row result: `coders-cafe-menu-gap-list-2026-10-26.csv`.

## Result

| | Entries | Notes |
|---|---|---|
| Supplied entries | **116** | 16 categories; 5 combos |
| Already seeded as a menu item | 56 | 52 one-to-one + 4 wing entries that the seed splits into 12 items (6 / 9 / 12 pc) |
| Already seeded as a modifier option | 2 | Extra Veggies (₹40, same), Make It a Cheese Melt (**₹50 supplied vs ₹60 seeded**) |
| **Not in the seeded menu** | **58** | 42 plain items, 1 combo, 10 add-ons, 5 "A / B" choice items |

Every one of the 64 seeded items maps to a supplied entry (none is orphaned). Prices of the 56 matched menu entries
agree with the seeded prices (the one price difference is the Cheese Melt add-on).

## Missing entries (58)

| Category (supplied) | Missing | Entries |
|---|---|---|
| Coders Fried Combos | 1 | 12 PCS MEGA FRIED (₹599) |
| Burgers / Wraps | 7 (all) | Classic Veg Cheese Burger 109, Paneer Cheese Burst Burger 140, Fried Chicken Boom Burger 160, BBQ Grilled Chicken Burger 170, Crunchy Chicken Burger 175, Paneer Wrap 140, "BBQ / Fried / Crunchy Chicken Wrap" 169 |
| Salads | 2 | Greek Delite Salad 160, Chicken Tikka Salad 185 |
| Oriental | 9 (all) | Chilli Paneer 199, BabyCorn Manchurian 209, Paneer Butter Masala 209, Chilli Chicken 209, Chicken Manchurian 220, Butter Chicken (Gravy) 220, Veg / Paneer / Chicken "Rice / Noodles" 189 / 199 / 209 |
| Beverages - Cold | 10 (all) | Signature Cold Coffee, Iced Latte, Affogato (Dessert), KitKat / Rose / Belgian Chocolate / Oreo / Nutella shakes, Ice Chocolate, "Lemon / Peach Iced Tea" (₹90-170) |
| Beverages - Hot | 8 (all) | Americano 70, Cappuccino 75, Flat White 70, Hot Chocolate 90; add-ons Extra shot, Chocochips, Whipping Cream, "Caramel / Hazelnut / Vanilla" (₹25 each) |
| Pasta | 2 | Pink Sauce Penne Chicken 215, Meatball Spaghetti (New) 205 |
| Pizza | 1 | Indian Barbecue Pizza (Regular 7" 129 / Medium 10" 225) |
| Pizza Add-ons | 1 | Chicken / Veg Topping 65 |
| Loaded Cheesy Fries | 5 (all) | Double Trouble 180, Chilli Paneer Chaos 220, Chicken BBQ 240, The Italian 240, No Mercy 220 |
| Loaded Cheesy Fries - Add-on | 5 (all) | Double Meat 90, Extra Loaded Cheese 120, Loaded Veggies 80, Cheese Sauce 45, Parmesan Cheese 90 |
| Mocktails | 7 (all) | Black Monster 179, Red Queen Punch 179, Blue Ice Lent 159, Banana Mojito 169, Green Ice Lent 169, Mint Mojito 149, Classic Fruit Punch 199 |

Seven whole categories do not exist in the seeded menu: Burgers / Wraps, Oriental, Beverages (cold, hot), Loaded Cheesy
Fries (+ its add-ons), Mocktails. The seeded menu has no beverage station or bar routing (every seeded item is on the
KITCHEN station); 21 supplied drinks (plus 4 hot-drink add-ons) would need a decision on a bar / counter station.

## Combos (5 supplied, 4 seeded)

- RESTORA has **no combo or bundle model** (no schema table; confirmed by searching `prisma/schema.prisma`). The four
  seeded combos are single flat-priced items with a name and no recipe.
- The supplied names carry the contents: "All Chicken Box (1 pc Hot & Crispy, 2 Peri Peri Strips, Cola)", "Chicken
  Popcorn + Fries Bucket (Large Popcorn + Med Fries)", "Boneless Hot Crispy Meal for 2 (2 pc + Reg Popcorn + 2 Cola)",
  "Epic Savings 9 pcs Fried", "12 PCS MEGA FRIED". A flat item cannot deduct the Cola, the fries or the popcorn
  from stock individually, and cannot print one line per component to different stations.
- Decision needed: launch with flat combos (no component stock deduction; recipe per combo if the chef approves one)
  or build the combo feature first (see the combo recommendation in the RC.3 record).

## Variants, sizes and naming differences

| Topic | Supplied | Seeded | Needs |
|---|---|---|---|
| Wings first size | "5 PC" ₹210 | "6 Pc" ₹210 (read from the board) | Owner confirms 5 or 6 |
| Wings structure | one entry, 3 sizes | 12 separate items | Keep 12 items or move to variants |
| Pizza sizes | "Regular 7"" / "Medium 10"" | "Regular" / "Medium" | Label wording only |
| Cheese Melt add-on | ₹50 | ₹60 | Owner confirms price |
| Chicken/Veg Topping, Loaded-fries add-ons, hot-drink add-ons | listed as menu rows | modifiers only for pizza | Modifier groups to create |
| "A / B" choices | "Peri Peri / Lemon Garlic Fries", "Lemon / Peach Iced Tea", "Veg Rice / Noodles" (x3), "BBQ / Fried / Crunchy Chicken Wrap", "Caramel / Hazelnut / Vanilla" | the fries is one item | Separate items, a required one-of modifier group, or one item: owner decides |
| Spellings | Arrabbiata, Sauce, Chicken 65, Panko, Aglio Olio, Farm Pizza | the boards' spellings (Arrabita, Sause, Chiken, Panco, Agli Olio, Farmpizza) | Owner picks printed vs corrected names |
| Name extras | "Creamy Alfredo Spaghetti (chicken)", "Chicken Arrabbiata Penne" | "Creamy Alfredo Spaghetti", "Chicken Arrabita Penne Chicken" | Label wording only |

Veg / non-veg flags agree on all 56 matched menu entries.

## What this analysis did not do and must not be inferred from

- **Prices** in the supplied file are the owner's supplied numbers; none is approved in RESTORA. The owner's price and
  GST confirmation (P0 B5) is still outstanding.
- **GST**: the supplied file has no tax field. RESTORA's default 5 % would apply; nothing was assumed beyond that.
- The file also carries recipe components, quantities and food-cost figures. They were **not** copied, checked or
  imported here. The chef-approval procedure in `docs/recipe-ingredient-signoff.md` still applies.
- 120 ingredients and 43 preps are listed with buy prices dated 2026-10-25; none was imported or used.

## Suggested import path (when approved)

1. Owner answers the decisions above (wings 5/6, Cheese Melt price, choice items, names, bar station, combos).
2. Import categories and items with prices and `veg` flags only, on a copy of the database first, through the existing
   `prisma/coders-cafe` seed shape or the menu bulk-import, with GST per item as the owner confirms.
3. Attach recipes only after chef approval. Items without an approved recipe stay "advisory" for stock.
