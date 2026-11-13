# Compliance and privacy review package (V6, prompt §20)

This package prepares, but does **not** perform, the reviews a qualified chartered accountant / tax adviser and a
lawyer must do. No legal or tax conclusion is drawn here. The detailed engineering notes are in
`docs/compliance-readiness.md` and `docs/data-retention.md`; this page lists what each reviewer should look at, where
it lives, and what changed in V6.

## For the tax reviewer (GST, invoicing)

| Topic | Where | V6 change / question |
|---|---|---|
| Tax invoice content and numbering (gap-free per outlet and financial year, series) | `services/invoicing.ts`, `domain/gst.ts` | Unchanged. **Question:** must the printed B2C invoice carry the words "Tax Invoice", HSN / SAC, or buyer details under Rule 46 for a restaurant? Templates keep statutory lines fixed; adding wording waits for this answer (`RECEIPT_TEMPLATE_SPECIFICATION.md` decision 6) |
| CGST / SGST / IGST split and rounding | `splitTax`, invoice lines | Unchanged |
| Credit notes on refunds | `issueCreditNoteTx` | Unchanged |
| Reprints | ACC-D1 fix + template snapshot | An issued invoice reprints exactly as issued, including its template |
| Business day vs. invoice date | `BUSINESS_DAY_SPECIFICATION.md` | Reports use the business day; invoice dates use the issue instant in the outlet timezone. **Question:** acceptable for returns? |
| Offline / multi-device numbering (future Sync V2) | `DESKTOP_CLOUD_ACCEPTANCE.md` §3 | Proposes per-device invoice series. **Question:** permissible, and how must series be declared? |
| Aggregator orders invoiced by the platform | `EXTERNALLY_INVOICED` sources | Unchanged |

## For the privacy / legal reviewer (India DPDP Act 2023 and general)

| Topic | Where | Status |
|---|---|---|
| Personal data collected (guests: name, phone, email, birthday; staff: name, email, phone) | Schema `Customer`, `User` | Inventory in `data-retention.md` §1 |
| Consent for marketing (per channel, recorded) | `growth` consent services | Exists; review wording |
| Privacy notice, purpose limitation | Customer web pages | Text needs legal review |
| Retention and deletion | `data-retention.md` §2–3 | Manual procedure; no in-app erasure workflow |
| Data export / access requests | Manual (`data-retention.md` §3) | No in-app workflow |
| Account deactivation | Staff deactivate; guests manual | — |
| Access control and audit logs | RBAC, audit log, tenant isolation tests | V6: cashier least privilege, cross-tenant tests |
| Breach handling and incident procedure | `docs/incident-response.md` if present; runbooks (handover) | Needs a named contact and timelines from the Owner |
| Processors (hosting, email, SMS, storage) | External dependency register | Contracts / DPAs are the Owner's |
| Software licences of dependencies | `package.json` | **Not reviewed in V6**: run a licence report before distribution |

## For the payment-provider review

Provider obligations (Razorpay / SBI UPI onboarding, PCI scope): RESTORA never handles card data; UPI and gateway
flows verify payments server-side (signatures, webhook verification, idempotency). Provider onboarding is external
(register).

## Status

All three reviews: **NOT STARTED** (external). Release gate 12 stays BLOCKED until they are done and their findings
addressed.
