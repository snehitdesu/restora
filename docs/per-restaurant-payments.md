# Per-restaurant online payments (spec, draft)

Status: draft for review. No code changed yet. Blocked for live use on SBI UPI (not implemented; waiting for SBI's API specification and UAT access).

## Status (2026-11-26)

| Item | Status |
|---|---|
| 1. Checkout uses the restaurant's own connection | Done (`paymentRouting.ts`, commit 7d56394) |
| 2. Confirm / refund use the same connection | Open: needs the payment to record its connection (schema change) and an adapter that takes per-restaurant credentials |
| 3. Health check per restaurant | Done |
| 4. Webhooks routed by merchant id only | Already implemented before this work (`webhookTenant.ts`); `tests/domain/webhook-tenant.test.ts` passes |
| 5. Write-only credential entry | Server side done and tested (encrypted, write-only, never audited in clear). The settings screen has no credential fields for PAYMENT connections yet; they depend on the chosen provider |
| 6. App-wide setting only outside production | Done |

Decisions: direct model chosen (each restaurant settles into its own account), pending confirmation by a payment-regulation adviser. Provider not chosen: SBI UPI needs SBI's specification and UAT access; Razorpay was retired for new checkouts on 2026-10-20 (commit 2ba65ee; no reason recorded) and re-enabling it is a product decision.

## Problem

Guest checkout takes its provider from one server-wide setting, `PAYMENT_PROVIDER`
(`getCheckoutProvider()` in `src/integrations/payment/index.ts`, used by
`src/server/services/guestOrdering.ts`). On the shared `restora-app` deployment that means every
restaurant's guests pay into the same merchant account. Setting one restaurant's SBI UPI account there
would send every other restaurant's money to it.

## Target behaviour

1. Each restaurant connects **its own** payment account in its own RESTORA workspace. The money settles
   to that restaurant's bank account, not to a RESTORA account.
2. Guest checkout uses the **order's restaurant's** connection, looked up by `organizationId`.
3. A restaurant with no connected live payment account gets "online payment unavailable" and the
   guest is told to order with staff (current behaviour).
4. `PAYMENT_PROVIDER` is no longer used for live orders. It may remain only as a test-mode fallback
   on non-production deployments.

## Existing pieces to reuse

- `IntegrationConnection` (`prisma/schema.prisma`) already has `kind = "PAYMENT"`, `provider`,
  `status` (CONNECTED), `mode` (SANDBOX / LIVE), `credentialsEnc` (AES-256-GCM, write-only),
  `externalRef` (the provider's merchant id for this tenant) and `webhookSecretEnc`.
- `INTEGRATION_SECRETS_KEY` encrypts those secrets (`src/server/integrations/secrets.ts`).
- Inbound webhooks already bind a tenant only through `externalRef`, never through the request body.
- `integrations.ts` already runs a health check per PAYMENT connection.

## Required changes (scope)

1. **Resolve the gateway per restaurant.** Replace the global `getCheckoutProvider()` calls in
   `guestPaymentOptions`, `startGuestPayment`, and the order-check path (around `checkNewOrder`) with a
   lookup: `IntegrationConnection` where `organizationId = order.organizationId`, `kind = "PAYMENT"`,
   `status = "CONNECTED"`, and `mode = "LIVE"`. Build the provider from its decrypted credentials.
2. **Confirm with the same connection.** The confirm/verify path (around line 793 of `guestOrdering.ts`)
   must use the gateway that created the payment, found through the payment's organization.
3. **Health check per restaurant.** `guestPaymentOptions` caches health per gateway name and mode. The
   cache key must include the organization id, so one restaurant's outage does not affect another.
4. **Webhooks.** Map each inbound payment webhook to its tenant through `externalRef` only, then check
   the tenant's `webhookSecretEnc`. Reject unknown merchant ids.
5. **Settings UI.** The owner enters the provider credentials in the payment integration screen. The
   stored credentials are write-only: the UI shows only "connected" and the last check time.
6. **Keep the old path for tests.** When `PAYMENT_PROVIDER` is set, it may be used only when
   `ALLOW_MOCK_PROVIDERS=true` on a non-public deployment, as today.

## Tests required before any live use

- Two restaurants, A and B, each connected to a different test merchant. A guest order for A is
  created with A's credentials; an order for B never uses them.
- A restaurant with no connection shows "online payment unavailable" and cannot create a payment.
- A webhook for merchant A is rejected when the body claims organization B.
- Credentials are never returned by any API or written to logs.
- Health checks of A do not change the status shown for B.

## Open items (must be settled before live use)

- **Regulatory and settlement model.** Confirm with a payment-regulation adviser whether each
  restaurant can collect directly into its own account through the provider, or whether RESTORA would
  need a licensed payment aggregator arrangement. Do not launch online payments until this is settled.
- **Provider.** SBI UPI is not implemented (`SBI_UPI_IMPLEMENTED = false`). Needs SBI's API
  specification and UAT access. Razorpay is retired for new payments.
- **Refunds and disputes.** Who handles them for each restaurant, and how refunds are recorded.
- **Staff-ordering fallback.** Confirm that staff ordering remains available when online payment is
  down.
