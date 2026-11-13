# Stock demand forecasting: specification (V6 increment 10)

| | |
|---|---|
| Increment | **10**: demand forecasting with explanations, confidence, overrides, accuracy and draft indents |
| Status | SPECIFIED 2026-11-14; model implemented and unit-tested (`src/domain/forecast.ts`, `tests/domain/forecast.test.ts`); service / screen: see the tracker |
| Replaces | Nothing. The reorder screen keeps its reorder points; the forecast is shown beside them and labelled as an estimate |

## 1. What it does

For each stocked material at an outlet, from its recorded usage (stock ledger consumption: sales consumption, issues,
production, wastage), RESTORA estimates the usage of the next 1–14 days and shows:

- the estimate per day and in total, with an 80% band;
- a confidence (HIGH / MEDIUM / LOW) and a plain-language explanation ("About 4.2 kg a day…; Saturdays run 40%
  higher; 1 unusual day was capped…");
- whether today's stock plus open purchase orders covers the horizon, and the shortfall if not;
- "Insufficient history" instead of a number when fewer than 14 days of usage exist.

A forecast is **never presented as guaranteed demand**, and it **never creates a purchase order**. A manager can turn a
shortfall into a **draft indent**, which goes through the existing indent → approval → purchase order workflow.

## 2. Model

`src/domain/forecast.ts` (pure, deterministic, no external service or package):

| Step | Rule |
|---|---|
| History | Daily usage from the first day the material was used, up to 56 days, ending yesterday (outlet business day). Missing days are zero usage |
| Minimum | 14 days of history; below that: `INSUFFICIENT_HISTORY` |
| Outliers | Days above median + 3 × robust spread (MAD × 1.4826; mean absolute deviation × 1.25 when MAD is 0) are capped and counted |
| Weekday pattern | Weekday mean / overall mean, shrunk towards 1 by n / (n + 2) |
| Level | Mean of the last 28 days with the weekday pattern removed |
| Forecast | level × weekday factor per day |
| Band and confidence | Residual standard deviation; band ± 1.28 sd (never below 0); confidence from sd / level (< 0.25 HIGH, < 0.5 MEDIUM, else LOW) |
| Seasonality beyond the week | Not modelled (festivals, months). Overrides cover known events |

## 3. Overrides

A manager may override the forecast total for a material and horizon with a reason (for example "Diwali week: double").
Overrides are stored, audited (who, when, from what to what, why) and shown next to the model's number; the model's own
number is kept so its accuracy is still measured.

## 4. Accuracy

Each forecast that is shown can be **recorded** (a snapshot: per-day forecast, horizon, model version). When its
horizon has passed, the actual usage is compared:

- **MAPE** over days with non-zero actual usage (a percentage of zero is undefined);
- **WAPE** (total absolute error / total actual) over all days, which stays defined for slow movers.

Accuracy is only reported for horizons that have fully passed. Until then it says "pending".

## 5. Permissions

`inventory.view` to see forecasts; `indent.create` to create a draft indent from a shortfall; overrides need
`inventory.adjust` or `purchase.create`. Everything is outlet-scoped and tenant-scoped (another organization's outlet is
not found).

## 6. Acceptance tests

1. Below 14 days: no number, the reason shown (model + service).
2. Steady usage → the level equals usage, HIGH confidence; a weekday pattern is learnt; a one-off spike is capped.
3. Explanation and confidence on every line of the screen.
4. Override: stored with reason and audit; the model value kept; the override shown.
5. Accuracy: a recorded forecast whose horizon has passed gets MAPE / WAPE from the ledger; a pending one does not.
6. Draft indent from a shortfall: created as DRAFT (no purchase order, no approval skipped).
7. Tenant and permission checks.
