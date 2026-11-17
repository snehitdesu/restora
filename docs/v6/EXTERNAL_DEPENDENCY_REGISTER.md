# RESTORA V6 external dependency register

Status values:

- **Sandbox verified**
- **Live verified**
- **Awaiting access** (implemented; waiting for provider access)
- **Not implemented**
- **Blocked** (commercial or onboarding dependency)

| Dependency | Feature | Required access / person | Status 2026-11-13 | Can proceed without it | Cannot be done without it | Launch impact |
|---|---|---|---|---|---|---|
| SBI UPI merchant API | Online UPI payments | SBI merchant onboarding and API credentials; Owner + bank | Awaiting access (adapter + bank emulator, acceptance with the emulator) | Adapter hardening, status polling, expiry, reconciliation against the emulator | Live verification | Till UPI and cash work without it |
| ~~Better Auth packages (`better-auth`, `@better-auth/prisma-adapter`; possibly `@better-auth/electron`, `@better-auth/passkey`)~~ | ~~Unified authentication (6b)~~ | — | **WITHDRAWN 2026-11-16**: Owner decision, keep existing RESTORA authentication; Better Auth rejected (`BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md`). Not to be installed | — | — | No longer required for V6 authentication sign-off (6b redefined) |
| Razorpay account | Gateway payments, refunds | Razorpay test keys (sandbox), then live KYC; Owner | Not implemented for new checkouts (adapter disabled; legacy refunds) | Adapter, signature and webhook verification, recorded-fixture contract tests | Sandbox run needs test keys (free, Owner signs up); live needs KYC | Optional if SBI UPI is the gateway (decision D-2) |
| Zomato partner API | Aggregator orders, menu, status | Zomato partner onboarding and API docs (not public); Owner | Blocked (mock only) | Normalised order model, idempotent ingestion, status mapping, reconciliation from settlement files (exists) | Any real adapter: the endpoints and fields are not publicly documented and **will not be invented** | Settlement-file reconciliation still works |
| Swiggy partner API | Same | Swiggy partner onboarding | Blocked (mock only) | Same | Same | Same |
| E-mail provider (Resend adapter) | Reset, invitations, receipts, reports | Resend account + verified sending domain; Owner / DNS | Awaiting access | Templates, queue, retries | Delivery | Reset and invitations fall back to links shown on screen |
| SMS / WhatsApp (Twilio adapter) | Campaigns, reminders | Twilio account; WhatsApp sender approval; DLT registration (India SMS) | Awaiting access | Consent, queue | Delivery | Campaigns cannot send |
| Object storage | Durable exports, logos, backups | Bucket (S3-compatible) + keys; Owner / hosting | Not implemented | Storage interface, local implementation, tests with a local emulator **if already installed** (no new software without approval) | Durable hosted exports | B-15 stays open |
| External scheduler | Hosted jobs while the app is idle | Antideploy cron or an equivalent hitting `/api/cron` | Not configured | Endpoint and claims exist | Running while idle | B-14 stays open |
| Hosted Owner account | All hosted use | The Owner runs bootstrap (B-01) | Not done | — | Hosted acceptance with real roles | Hosted unusable |
| Neon backup / PITR | Hosted restore rehearsal | Provider console access | Not reachable (B-02) | Runbook; local rehearsal (done, cold copy) | A provider-level rehearsal | Go-live risk |
| Support recovery key custody | Owner recovery with no codes and no e-mail | Owner confirms the offline private key | Unconfirmed (B-05) | — | — | Last-resort recovery |
| Physical printers (58 / 80 mm, A4), cash drawer | Hardware acceptance | Devices on site; Owner present | Not tested (B-20) | Simulated and driver tests | Sign-off | Printed output trust |
| GitHub Actions billing | CI evidence | Owner billing | Blocked (B-04) | Local runs | CI runs | Merge evidence |
| Fable testers | Real-user acceptance | Owner runs the sessions | Not run | Kit | Findings | Release decision |
| `PUBLIC_BASE_URL` (production value) | QR and setup links | Owner / hosting console | Unconfirmed (B-13) | — | — | Wrong links |
| Petpooja, Tally gateway, Zoho, Google Sheets | Imports / accounting | Accounts | Awaiting access (adapters) | — | Live | Tally file export works |
| **Added 2026-11-14 (V6 autonomous execution)** | | | | | | |
| Object storage for exports (S3-compatible, private) | Durable hosted exports (increment 14) | Bucket + scoped key; Owner / hosting | **Code ready** (`EXPORT_STORAGE=s3`, `DURABLE_EXPORTS_AND_SCHEDULER.md`); not configured | Everything in code; tests with a storage double | Durability across deploys | B-15 stays open |
| Independent penetration test | Security gate | An independent tester (not the engineering team or Claude) | Not arranged | Internal reviews, route sweep, tenant tests | Release gate 3 | Production release |
| Qualified tax review (GST invoice content, Rule 46 wording, per-device invoice series for Sync V2) | Compliance gate, templates, Sync V2 | Chartered accountant / tax adviser | Not arranged | Templates keep statutory content fixed | Changing invoice wording or numbering | Release gate 12 |
| Qualified privacy / legal review (DPDP Act 2023, retention, consent, notices, licences) | Compliance gate | Lawyer | Not arranged | `docs/compliance-readiness.md`, `docs/data-retention.md` | Legal sign-off | Release gate 12 |
| Clean Windows machine / VM for V6 desktop runs | Desktop gate, Desktop Cloud Mode | A clean VM the Owner approves for this work (RestoraTestVM is protected) | Not available for V6 | Unit and policy tests | Install / upgrade / restart qualification | Release gate 6 |
| Code-signing certificate | Signed installer | Certificate purchase (Owner) | Not available | Unsigned builds for testing | Signed distribution | Windows SmartScreen warnings |
| Owner decision D-2 (Razorpay re-enable) | Increment 15 | Owner | **Not pursued: increment 15 explicitly excluded from V6 (2026-11-14)** | — | — | None for V6 (Razorpay checkout stays retired) |
| Owner decision D-4 (loyalty on partial refunds) | Increment 13 | Owner | Recorded default: kept on partial, reversed on full refund | Tests pin the current rule | Proportional claw-back | Loyalty fairness |
| ~~Better Auth gate B (approval + exact package versions)~~ | Increment 6b | Owner | **CLOSED 2026-11-16: rejected** (keep existing auth) | `BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md` | — | Authentication sign-off now follows `docs/security/AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md` |
| Cooperating restaurant for a pilot | Release gate 13 | Owner + a restaurant | Not arranged | Staging acceptance package | Pilot evidence | Production release |

`RESTORA_V6_EXTERNAL_DEPENDENCIES.md` is the narrative companion; this table is the register.
