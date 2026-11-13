# RESTORA V6: deferred features

## F-1 Multi-restaurant / multi-outlet portfolio management: **Deferred by explicit product decision**

Out of scope for V6:

- A central menu across outlets.
- Cross-outlet inventory pooling and procurement.
- Centralised staff access across independent outlets.
- Cross-outlet operational and portfolio reporting.
- Franchise workflows.

**What remains in scope and must keep working.** The existing data model already lets one organization have several
outlets, and V6 keeps that working without extending it:

- Outlet settings.
- Inter-outlet stock transfers (TRANSFER-001).
- Outlet-scoped roles.
- Outlet-level numbering of invoices, KOTs and tokens.

**This is not tenant isolation.** Deferring the portfolio product does not relax restaurant-level data isolation. That
remains mandatory (see `RESTORA_V6_SECURITY_PLAN.md`).

## Candidate deferrals awaiting an Owner decision (default shown)

| Item | Default | Reason |
|---|---|---|
| Menu scheduling / dayparts (D-3) | Defer to V6.1 | Not in any earlier specification; no model exists |
| zod 4 upgrade | Defer (mitigated by `assertJsonBounds`) | Major upgrade; `docs/engineering-master/ZOD4_MIGRATION.md` |
