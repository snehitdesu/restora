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
| Better Auth packages (`better-auth`, `@better-auth/prisma-adapter`; possibly `@better-auth/electron`, `@better-auth/passkey`) | Unified authentication (6b) | Owner approval of the assessment and of each package at an exact version | Not requested yet (assessment pending) | Assessment, migration design, acceptance matrix, tests against current auth | Implementation | Required before V6 authentication sign-off |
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

`RESTORA_V6_EXTERNAL_DEPENDENCIES.md` is the narrative companion; this table is the register.
