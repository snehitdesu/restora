# RESTORA V6 execution tracker

Updated 2026-11-13.

| Stage | Work item | Pri | Status | Code | Tests authored | Tests executed | Browser | Blockers / approvals |
|---|---|---|---|---|---|---|---|---|
| 0 | Environment + interrupted-work recovery | — | Verified | — | — | — | — | — |
| 1 | Inventory, architecture, plans (11 docs in `docs/v6/`) | — | Implemented | — | — | — | — | Owner review of decisions D-1..D-3 |
| 2 | Business day unification (D-1) | P0 | Ready for implementation | — | — | — | — | Default 00:00 unless the Owner objects |
| 2 | Tenant-scope comment fix + static test (SEC-V6-01) | P0 | Ready | — | — | — | — | — |
| 3 | Cashier least privilege (B-11) | P0 | Investigating | — | — | — | — | — |
| 3 | Hosted Owner (B-01) | P0 | Blocked by owner approval | — | — | — | — | Owner runs the bootstrap |
| 4 | Customer token | P1 | In progress (uncommitted code recovered) | Partial | No | No | No | RAM ≥ 4 GB for tests |
| 4 | Per-outlet KOT counter (ACC-D3) | P0 | In progress (uncommitted) | Yes | No | No | — | PostgreSQL run (approved) |
| 6 | Bill / receipt template editor | P1 | Not started | — | — | — | — | — |
| 7 | Forecasting | P1 | Not started | — | — | — | — | — |
| 8 | Roster ACC-D4 | P1 | Not started | — | — | — | — | PostgreSQL build (approved) |
| 10 | Razorpay / SBI / Zomato / Swiggy | P2 | Blocked by external dependency (live); internal work not started | — | — | — | — | Register |
| 11 | Desktop Cloud Mode + sync | P1 | Not started | — | — | — | — | — |
| 12 | Durable exports / jobs / backups | P1 | Not started | — | — | — | — | Storage + scheduler (Owner) |
| 13 | Hardware | P2 | Blocked (hardware) | — | — | — | — | Devices |
| 16 | Fable sessions | — | Blocked (people) | — | — | — | — | Owner runs them |

## Evidence log

| Date | Check | Command | Result |
|---|---|---|---|
| 2026-11-13 | Free RAM before work | `Get-CimInstance Win32_OperatingSystem` | 3.84 GB: below floor; nothing run |
