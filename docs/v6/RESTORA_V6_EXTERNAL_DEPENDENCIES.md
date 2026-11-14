# RESTORA V6 external dependencies

The authoritative table is `EXTERNAL_DEPENDENCY_REGISTER.md`. This note states the policy.

1. **No invented APIs.** Zomato and Swiggy partner APIs are not publicly documented. V6 builds the provider-neutral
   pipeline (normalised order, idempotent ingestion, status mapping, settlement reconciliation) and keeps the mock as a
   *labelled* test adapter. A real adapter is written only from official partner documentation once the Owner has
   partner access.
2. **Sandbox before live.** Razorpay has a free test mode. Once the Owner provides test keys, the sandbox run counts as
   "Sandbox verified". Until then, contract tests use recorded official response shapes and are labelled as such.
3. **SBI UPI** stays "Awaiting access". The emulator proves the flow, not the bank.
4. **Messaging and e-mail.** The adapters exist. "Live verified" requires a delivered test message to an Owner-owned
   address or number.
5. Every External row stays External in the final report until live evidence exists.

6. **Increment 15 is explicitly excluded** (Owner, 2026-11-14): Razorpay sandbox re-enablement and aggregator pipeline hardening are not part of V6. Razorpay checkout stays retired; nothing about its activation changes.
