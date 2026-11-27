# Per-restaurant online payments (spec, draft)

Status: draft for review. No code changed yet. Blocked for live use on SBI UPI (not implemented; waiting for SBI's API specification and UAT access).

## Status (2026-11-26, end of day)

Decisions (product): direct model; **Razorpay first** (re-enabled for new checkouts; SBI UPI later, once SBI sends
its API specification and UAT access); a payment records the connection that created it (`Payment.connectionId`,
additive migration `20261126100000_payment_connection`). Pending: confirmation by a payment-regulation adviser.

| Item | Status |
|---|---|
| 1. Checkout uses the restaurant's own connection | Done (`paymentRouting.ts`) |
| 2. Confirm / refund / recheck use the same connection | Done: `gatewayForPayment` (verify, gateway refunds, pending-payment recheck) |
| 3. Health check per restaurant | Done |
| 4. Webhooks routed by merchant id only | Already implemented (`webhookTenant.ts`); tests pass |
| 5. Write-only credential entry | Done: Razorpay key id / key secret fields; encrypted, write-only, never audited in clear |
| 6. App-wide setting only outside production | Done |
| Per-restaurant credentials | Done for Razorpay: a connection's adapter uses only its own keys (`useEnvironment: false`) |
| Guest checkout UI | Razorpay Checkout restored on the guest order pages; its hosts allowed on `/o/*` only |

Rules enforced when a restaurant connects Razorpay: key id must be `rzp_test_…` (SANDBOX) or `rzp_live_…` (LIVE);
a CONNECTED Razorpay connection must have its own keys **and** its own webhook secret; the account id
(`acc_…`) binds webhooks to the restaurant.

### Before production

1. Move the payment commits onto the live release line (`feat/owner-signup`, live `97ceb87`). This branch
   started from an older base and also carries unfinished Owner Dashboard commits, so it is not deployable as is.
2. Run the full suite on the release line, plus the PostgreSQL suite (needs the test VM's PostgreSQL binaries).
3. Razorpay test mode end to end with a real `rzp_test_` account: connect, pay from a phone, webhook, refund.
4. Fresh verified production backup (`backup-production.mjs`), then deploy; the migration runs on start.
5. The restaurant connects its own `rzp_live_` account (key id, key secret, account id, webhook secret) and sets
   the webhook URL `https://<app>/api/webhooks/payment/razorpay` in its Razorpay dashboard.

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
  specification and UAT access. Razorpay is the provider for new per-restaurant checkouts (decision of
  2026-11-26; see Status above). Legacy Razorpay payments are kept only for their webhooks and refunds.
- **Refunds and disputes.** Who handles them for each restaurant, and how refunds are recorded.
- **Staff-ordering fallback.** Confirm that staff ordering remains available when online payment is
  down.
