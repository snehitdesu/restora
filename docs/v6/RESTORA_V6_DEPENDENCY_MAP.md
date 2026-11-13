# RESTORA V6 dependency map

`A → B` means B needs A first.

```
Stage 2  business-day unification (D-1) ─┬─→ Stage 4 token (business date)
         tenant-isolation tests ─────────┤   Stage 5 day close / reports
         counter service (counters.ts) ──┘
Stage 3  narrow finance permissions ─────→ Stage 5 cashier drawer / shift screens
         Owner onboarding (hosted) ──────→ every hosted acceptance with a real Owner (B-01, Owner action)
Stage 4  token + KOT counter ────────────┬→ Stage 6 template fields (token on the bill)
                                          ├→ Stage 11 offline token rule (provisional reference)
                                          └→ Stage 9 notifications that mention the token
Stage 5  payment state / refunds ────────┬→ Stage 9 loyalty / coupon / referral reversal
                                          └→ Stage 10 provider payments (Razorpay, SBI UPI)
Stage 6  template engine ───────────────→ Stage 13 hardware acceptance of real output
Stage 7  forecasting ←── recipes, sales history, stock ledger (existing)
Stage 10 providers ←── external access (EXTERNAL_DEPENDENCY_REGISTER)
Stage 11 Cloud Mode ←── stable entity versions on orders, payments and stock (Stages 4, 5 and 7 settled first)
Stage 12 durable jobs / exports ←── storage provider + external scheduler (Owner / hosting)
Stage 16 final testing ←── all above frozen; ≥ 4 GB RAM; PostgreSQL binaries (approved for V6)
```

## Critical path

Stage 2 (business day) → Stage 4 (token) → Stage 6 (templates) → Stage 11 (sync rule for tokens).

Stage 3 (B-11) and Stage 5 run in parallel with Stage 4.

## External gates (cannot be engineered around)

| Gate | What it blocks |
|---|---|
| Hosted Owner (B-01) | Real hosted acceptance |
| Provider accounts | Live status for SBI, Razorpay, Zomato, Swiggy, Twilio and Resend |
| Hardware | Physical printer and drawer sign-off |
| Fable sessions | Real-user acceptance |
| CI billing (B-04) | CI evidence |
| Neon restore access (B-02) | Hosted restore rehearsal |
