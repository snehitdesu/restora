# RESTORA product backlog, 2026-11-27

Status key: **DONE (branch)** = built and tested on `feat/per-restaurant-payments`, not deployed.
**UI** = still needs a screen. **NEEDS DECISION** = a business rule must be chosen first.
Effort: S ≤ 1 day, M 2–5 days, L > 1 week. Priority: P0 now, P1 next, P2 later, P3 idea.

## 1. Billing and POS (1–15)
1. Pause online ordering per outlet — DONE (branch), UI present. S
2. Remove a sent line before cooking starts (manager, with reason) — NEEDS DECISION. M
3. Percentage discount at the counter with a reason — P1, S–M
4. Discount report grouped by reason and person — P1, S
5. Show who applied each discount on the bill — P2, S
6. Split bill by item (already partly built) — finish the UI for equal and item splits — P2, M
7. Tip line on the bill with a clear "not included in tax" label — P2, S
8. Round-off line shown separately on the bill — P2, S
9. Hold-order reminder after 20 minutes on hold — P2, S
10. Quick re-order of the last bill for a repeat table — P3, M
11. Keyboard shortcut sheet on the POS screen — P3, S
12. Warn before closing the till with unpaid open orders — P1, S
13. Card and UPI payment split on one bill (check existing support first) — P2, M
14. Void a settled bill only with refund flow — exists; add a one-line explanation on the screen — P2, S
15. Show the bill's GSTIN and place-of-supply status before printing — P1, S (needs accountant)

## 2. Kitchen and KDS (16–25)
16. Ticket age colour: the kitchen screen already has its own lateness rules (expected prep times); the separate helper was removed 2026-11-28. Remaining: label a paid but unaccepted ticket. S
17. Configurable ticket age thresholds per station: covered by the existing expectations; verify before building. S
18. Sound alert when a new ticket arrives — P2, S
19. Bump a ticket from the KDS and show "ready" to the captain — check existing; P1, S
20. Print a cancellation slip for a voided line — P1, M
21. Station load: count open tickets per station — P2, S
22. Recall the last bumped ticket — P2, S
23. Show allergy notes in red on tickets — P1, S
24. Kitchen prep time per dish (average of recent tickets) — P3, M
25. Show late orders on the owner dashboard — P2, S

## 3. Captain and mobile (26–33)
26. Offline captain queue (orders while Wi-Fi drops, sent once) — P1, L
27. Captain sees table timers — P2, S
28. Captain sees which dishes are sold out before ordering — exists; verify — P1, S
29. One-tap "call the manager" from captain app — P3, S
30. Captain app shows the outlet's pause status — P1, S
31. Captain app warns when a table has an unpaid bill — P2, S
32. Captain can transfer a table to another captain — check existing; P2, S
33. Large text mode for the captain app — P3, S

## 4. Guest ordering and QR (34–45)
34. Guest sees a clear "paused" message — DONE (branch) with pause switch. S
35. Guest order status page with a refresh-safe link — exists; verify — P1, S
36. Show estimated wait time to guest from average ticket time — logic DONE (branch, `guestWaitEstimate`); UI pending. M
37. Guest allergy and spice notes per item — P1, S
38. Guest can see the bill before paying — P1, S
39. Guest refund wording shown at checkout — P1, S (needs legal text)
40. Guest consent notice at ordering — P0 before live guest orders (legal checklist 2.1), M
41. Guest data erasure request workflow — P0 (checklist 2.3), L
42. Guest data export — P1 (checklist 2.4), M
43. Table QR reprint sheet with the restaurant logo — P2, S
44. Accessibility: keyboard and screen-reader pass on the guest menu — P1, M
45. Guest menu in a second language — P3, M

## 5. Payments (46–55)
46. Per-restaurant Razorpay connection — DONE (branch) with checklist; Razorpay test pending. —
47. Go-live checklist on the Razorpay form — DONE (branch). —
48. Payment reconciliation: restaurant payments vs gateway settlements — logic DONE (branch, `paymentReconciliation.ts`); gateway import and screen pending. M
49. Daily payment summary e-mailed to owner — P2, S
50. Refund reason required and recorded — check existing; P1, S
51. Failed-payment retry guidance for the guest — P1, S
52. Payment health alert to owner when the gateway check fails — P1, S
53. Show settlement date expectations to the owner — P3, S
54. Chargeback log (manual entry) — P2, M
55. Live payments switch with two-person approval — P1, M (after legal sign-off)

## 6. Inventory and procurement (56–65)
56. Waste log with reason (kitchen) — partly exists; add a quick screen — P1, S
57. Supplier price history on reorder screen — P2, S–M
58. Low-stock alert e-mailed daily — exists as digest; verify — P1, S
59. "86 it" automatic when stock hits zero — P1, M
60. Stock count sheet printable — P2, S
61. Expiry date tracking for perishables — P2, M
62. Par level suggestions from last 4 weeks of use — P3, M
63. Goods receipt with supplier invoice number check — P2, M
64. Recipe yield variance report — P2, M
65. Purchase order PDF to supplier — P2, S

## 7. Menu and pricing (66–71)
66. Bulk price change by category with preview — P2, M
67. Item-level margin warning (plate cost above a set share of price) — P2, S
68. Seasonal menu scheduling — P3, M
69. Menu item photos optimised for slow connections — P2, S
70. Duplicate-item check on menu import — P2, S
71. Tax rate missing warning on items — P1, S (needs accountant)

## 8. Reports and owner insights (72–81)
72. Average order value fixed to one definition across dashboard and reports — P0 (dashboard doc), S
73. Dashboard owner slices 1B and 1C — P1, M
74. Rollback rehearsal for the dashboard — P1, S
75. Wait-time and order-time report — logic DONE (branch, `orderWaitTime.ts`); report screen pending. S
76. Peak hours heatmap — P2, M
77. Best and worst sellers by week — P2, S
78. Staff sales leaderboard (opt-in) — P3, S
79. Daily close report printable — P1, S
80. Cash drawer variance report — P1, S
81. Month-end export for the accountant (see checklist 4.7) — P1, M

## 9. Customers and growth (82–88)
82. Feedback request after the meal — exists; turn on and measure — P1, S
83. Loyalty points preview at checkout — P2, S
84. Birthday offer with consent check — exists; verify — P2, S
85. Win-back list for guests not seen for 60 days — P2, S
86. Referral tracking report — P3, S
87. Marketing send limit per guest per week — P1, S
88. Consent withdrawal reflected in 24 hours — P1, S

## 10. Staff and access (89–93)
89. ADMIN permission inheritance (dashboard doc, S-2) — P1, M
90. Forced password change after reset — P1, S
91. Staff login activity list for the owner — P2, S
92. Shift start and end on the staff screen — P2, M
93. Remove staff access immediately on leaving — check existing; P1, S

## 11. Compliance and tax (94–97)
94. GST invoice field check before printing (see checklist 4.4) — P0, S (needs accountant)
95. Credit and debit note workflow (checklist 4.6) — NEEDS DECISION, L
96. E-invoicing readiness flag per outlet — P1, S (needs accountant)
97. Consent and erasure audit log export — P1, S

## 12. Reliability and operations (98–101)
98. Backup verification and restore rehearsal — P0 before next migration, M (restore script missing)
99. Print and kitchen-screen failure alert to owner — P1, S
100. Deploy from the live release line only (lineage check in the deploy script) — P0, S
101. Health dashboard for the owner: last backup, last sync, gateway status — P1, M
102. First-day setup checklist for a new outlet (blocks guest ordering until menu, tax, tables and staff exist) — logic DONE (branch, `outletSetupReadiness.ts`); screen pending. S
