# Metrics dictionary (one definition each; draft for the analyst and accountant to confirm)

Status: DRAFT 2026-11-28. The dashboard and reports must use exactly these meanings. Where today's screens differ, that is a bug to fix.
Decided 2026-11-28 (owner): the owner dashboard leads with **Total collected (tax included)**; Net sales before tax is second; average order value is labelled before tax. The accountant must confirm the wording.

| Metric | Definition | Includes tax? | Notes |
|---|---|---|---|
| Net sales | Sum of settled order totals before tax, after discounts, minus refunds | No | Business day of the outlet |
| Total collected | Money actually received (cash, card, UPI, wallet, gateway) minus refunds | Yes | What the owner counts in the drawer and bank |
| Billed | Sum of settled bill totals | Yes | Collected minus Billed should be zero ("Balanced") |
| Covers | Number of guests served | n/a | Needs party size on dine-in |
| Average order value | Net sales divided by number of settled orders | No | Show Total collected per order as the second line |
| Order-to-bill time | Time from order placed to bill settled, minutes | n/a | Average and 90th percentile; open orders excluded |
| Food cost percent | Plate cost of items sold divided by their net sales | n/a | Only items with an approved recipe; say how many are missing |
| Discount rate | Discounts divided by gross sales | No | By reason and by person |
| Void rate | Voided lines divided by lines sent | n/a | By reason |
| Table requests confirmed | Confirmed requests divided by requests received | n/a | Guest booking funnel |
| Stock variance | Counted minus expected stock, by item and week | n/a | |

## Data quality checks (run daily, show counts on a data-health screen)
Menu items with no approved recipe; items with no cost; items sold with a tax rate of 0 percent; outlets with no GSTIN while tax is charged; payments with no matching gateway settlement; days not closed.
