# rc.10 plan: offline billing for cloud-mode counters

Status: **approved by the owner 2026-12-04** (answers in §6). Building starts with slice 1.
Base: `docs/cloud-sync-status.md` §4 (why full two-way sync is a multi-month project) and the owner's decisions of
2026-12-04 below. This plan deliberately does **much less** than full sync: only new sales made at a counter while
the internet is down, sent to the cloud once it is back.

## 1. What the owner decided

| Question | Decision |
|---|---|
| Invoice numbers offline | A **separate invoice series per counter**, `CT1`, `CT2`, ... printed on the bill at once (`CT1/2627/00001`). The accountant confirmed this is fine for GST (owner, 2026-12-04). |
| What works offline | New orders + KOT print; bill + cash / counter UPI (cashier confirms the shop QR payment); discounts (with reason) and charges; cancel/void of an offline order before it syncs. |
| What stays online-only | Razorpay links, guest QR ordering, refunds and voids of synced bills, menu / price / stock edits, reports, day close. |
| How long offline | Until the **end of the business day** the counter went offline in. The day close waits until every counter has synced. |

## 2. What the guest and the cashier see

1. Internet drops. Within ~10 seconds the counter shows **"Offline billing: bills are saved on this counter and sent
   when the internet is back"** and switches to the offline POS screen. Nothing is lost from orders already sent.
2. Whoever was signed in on the counter when the internet dropped **stays signed in** and bills offline as themselves.
3. They take orders from the menu as it was when the counter was last online, print KOTs, bill, take cash or UPI.
   The bill shows the counter's invoice number (`CT1/2627/00001`) and the words "Billed offline at counter T1".
4. Internet returns. The counter sends each offline bill once, shows **"12 offline bills sent"**, and switches back to
   the normal cloud screen. Anything the cloud could not take exactly as billed (e.g. a price changed meanwhile) is
   listed for the Owner, never silently changed.
5. At the end of the business day, if the counter is still offline, it stops taking new offline bills and says
   **"Connect to the internet to send today's bills before starting tomorrow."**

## 3. Design

### 3.1 The counter

A cloud-mode counter already has its own identity: the **print station** token (`PrintStation`, issued by the Owner,
stored encrypted on the PC, used by the print agent). rc.10 extends it into a **counter**:

- `PrintStation` gets `offlineEnabled`, `invoiceSeries` (≤ 4 chars, unique per outlet, e.g. `CT1`), `lastSyncAt`,
  `pendingOffline` (reported by the counter), and `offlineSince`.
- The Owner turns offline billing on per counter on the existing Print stations screen and picks its series.
- The counter authenticates every offline call with its station token (no staff session needed), as printing does.

### 3.2 Offline data on the counter

Recommended: **reuse the desktop's local engine** (the same local server + SQLite + domain code that local mode runs),
started in a restricted "offline counter" role with its **own** database file (`offline.db`, never the local-mode
restaurant). Reasons: pricing, tax, charges, discounts, KOT and bill layouts are then computed by exactly the same code
as the cloud; nothing is re-implemented in a second place.

What the counter keeps (refreshed every 15 minutes while online, and on every sign-in):

| Data | Why | Notes |
|---|---|---|
| Menu, prices, modifiers, tax rates, charges, discount rules | to bill | read-only offline |
| Outlet details, receipt template, printer settings | to print | read-only |
| The signed-in person (id, name, permissions at this outlet) when the internet dropped | to bill as them | encrypted with the OS key store; no passwords or PIN hashes are stored |
| Business-day rule and current day | the offline limit | |
| Last invoice number used in this counter's series | gap-free numbering | the counter is the only writer of its series |

Rejected: a separate small offline web page (pricing/tax logic would exist twice and drift); browser storage on the
hosted site (can be wiped, cannot print to the local printer reliably).

### 3.3 Numbers

- **Invoices:** counter series `CT1/<FY>/<00001…>`, issued by the counter at payment, gap-free, only for offline bills.
  Online bills keep the outlet series. The cloud accepts a counter invoice only if it is exactly the next number of
  that series (a gap or a repeat is refused and reported; never renumbered).
- **KOT numbers:** offline KOTs print `T1-0001` (counter prefix + its own sequence), so they never collide with the
  outlet's KOT numbers.
- **Order tokens:** offline tokens print with the counter prefix (`T1-17`).

### 3.4 Sync: each offline bill exactly once

- Every offline order gets a client UUID when it is created. It travels as one operation `OFFLINE_ORDER` containing
  the order, its items, discounts and charges **as billed**, payments, KOT numbers, the invoice number, who did it and
  the original times.
- Cloud side: `POST /api/sync/offline-orders` (station token), applied in one transaction, recorded in
  `SyncOpReceipt` (`@@unique([organizationId, opId])`). Sending it again answers `ALREADY` and changes nothing.
- The cloud stores the order **as billed** (the guest has the paper bill): it does not re-price. It compares with the
  current menu and writes a **difference note** (price changed, item removed, tax rate changed) to an Owner review list.
- Stock is posted at sync time, with the original sale time recorded on the movement.
- Cancelled offline orders are sent too (with reason), for the audit trail. They have no invoice number.
- Order of sending: paid bills strictly in invoice-number order, one at a time. Because the cloud only accepts the next
  number, a refused paid bill **halts** that counter's queue: the counter shows it, the Owner gets a HIGH alert, and the
  Owner either fixes the cause or records that number as cancelled with a reason (Print stations -> the counter ->
  "Record invoice number as cancelled"; audited). Cancelled bills (no invoice number) keep flowing.
- The update button refuses to install while the counter still holds offline bills.
- A bill that arrives after its counter was revoked is taken (the money was probably taken) but always flagged HIGH:
  its time comes from the counter.

### 3.5 Day close

- `closeDay` gets one more blocker: **"Counter T1 has N offline bills not sent yet"** and **"Counter T1 has been
  offline since 14:05; its bills may not be sent yet"** (from `offlineSince` / `pendingOffline`).
- If a counter is lost (stolen, broken disk), the Owner can close anyway with a typed reason ("counter T1 lost; bills
  0012-0018 entered by hand"). If that counter's bills arrive later, they go into their own business day, which is
  marked **changed after close** for the Owner to review (the existing reopen flow).

### 3.6 Security

- Offline mode never stores the cloud session cookie, other outlets' data, customer lists, reports or anything not in
  §3.2. The offline database is a normal SQLite file in the Windows user's profile: the current database engine has no
  whole-file encryption, so the sensitive part (who is signed in) is encrypted separately with the OS key store.
- Offline, nobody new can sign in: the person signed in when the internet dropped keeps working as themselves. If
  RESTORA is closed and reopened while still offline, it reopens as that same person (identity kept encrypted with
  the OS key store) until the counter is online again; signing out offline ends offline billing on that counter.
- No passwords or PIN hashes are ever copied to the counter.
- The station token can be revoked from the cloud; a revoked counter's pending bills are still accepted once (so
  money is not lost), then it is refused.

## 4. Build slices (each ends with tests passing; nothing ships between slices)

| # | Slice | Main work | Tests that must exist | Estimate |
|---|---|---|---|---|
| 1 | Cloud: counter identity and series | `PrintStation` fields + migration; Owner screen; series validation (≤ 4 chars, unique per outlet) | migration; RBAC (Owner only); series uniqueness | 2 days |
| 2 | Cloud: offline-order ingest | `/api/sync/offline-orders`; as-billed storage; invoice from counter series; receipts; difference notes; stock at sync | same op twice = one order; invoice gap/repeat refused; price changed -> note, order kept as billed; cancelled order audited; revoked counter accepted once; tenant isolation | 4-5 days |
| 3 | Cloud: day close and counter status | blockers; "changed after close"; counter list with last sync / pending | close refused with pending bills; forced close needs reason; late bill flags the day | 2 days |
| 4 | Counter: offline engine | `offline.db`; snapshot download + refresh; keep the signed-in person; offline detection (health checks, not one failed request) | snapshot round-trip; restart offline keeps the same person; sign-out offline ends offline billing; detection does not flap on one timeout | 4-5 days |
| 5 | Counter: offline POS and printing | offline screen (order, KOT, bill, payment, discount, charges, cancel); local printing; end-of-day stop | bill totals equal the cloud's for the same cart (shared code); KOT and bill print on the mock and a real printer; day-end stop | 4-5 days |
| 6 | Counter: sync and review | queue, retry with back-off, counter-side list of refused bills; Owner review list | interrupted sync resumes without duplicates; 200 offline bills sync in order; network cut mid-request | 3 days |
| 7 | Release | packaging, 44 checks + new offline checks, an end-to-end drill (unplug the network for an hour of test sales, reconnect, close the day), paper test, rc.10 via the update button | | 2-3 days |

Total: about **3.5-4 weeks** of work.

## 5. What could go wrong, and the guard

| Risk | Guard |
|---|---|
| A bill synced twice (double revenue) | client UUID + `SyncOpReceipt` unique key; test sends every op twice |
| Invoice number gaps or repeats | counter is the only writer; cloud refuses anything but the next number; test for both |
| Counter and cloud price the same cart differently | same domain code; test compares totals for the same carts |
| Day closed while bills are still on a counter | close blocker; forced close only with a reason; late bills flag the day |
| Counter offline for days | stops billing at end of business day |
| Staff use the offline screen to dodge controls | offline scope excludes refunds, voids of synced bills, price edits; every offline action is audited as the signed-in person |
| Lost or stolen counter | no passwords or PINs on it; token revocable from the cloud; that person's session can be ended from the cloud |

## 6. Owner's answers (2026-12-04)

1. Offline sign-in: **whoever was signed in stays signed in** (no PINs on the counter).
2. Counter series: **`CT1`, `CT2`, ...**
3. Accountant: **a separate invoice series per counter is fine.**
4. Other rc.10 changes: the owner will list them over time.
5. Coders' Cafe already runs **cloud-only**, so no migration is needed before rc.10.
