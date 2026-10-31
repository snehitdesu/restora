# BLOCKERS

Outside this workspace. Work continued around them.

| ID | What | Why blocked | Impact | Owner |
|---|---|---|---|---|
| B-01 | Live payment gateway / SBI UPI | No authentic provider credentials; adapters fail closed | Cannot claim UPI live, settlement feed, or real captures | External |
| B-02 | Production / restaurant backup drill | Not authorized to touch production or RC.1 data | Restore evidence stays on disposable DBs | Owner |
| B-03 | Pilot restaurant acceptance | Needs a real shift | Commercial readiness | Owner |
| B-04 | Email delivery (Resend) | Keys not configured here | Verification / reset mail 503 by design | Ops |
| B-05 | PostgreSQL RLS | Deployment decision; single-org for V1 | Defence in depth deferred | Owner |
| B-07 | Local PostgreSQL cluster | `psql` is not on PATH (2026-10-31). Do not install without approval. Plan is in `IMPLEMENTATION_PLAN.md`. | PG migration generated, not applied | Infra |
| B-08 | Staging load test | Needs a staging DB | Contention / query plans unverified at load | Infra |
| B-09 | Headed enrolled till / packaged desktop / real hardware | Unenrolled `/lock` was opened on a disposable dev server (E-16). Enrolled keypad, PIN switch, printers, installer, and `desktop:verify` were not run here | Enrolled on-screen PIN, hardware, Windows installer | Prashanth (RC.5) / this branch later |
| B-RC5 | RC.5 release qualification | **Prashanth's responsibility.** Do not interfere with his branch, VM, protected RC.1 installation, or release evidence. | This branch must not merge over that work | Prashanth |

B-06 unused (reserved).
