# Business-day specification (V6 increment 1)

Owner decisions (2026-11-13):

- One authoritative business-day configuration per outlet, default 00:00.
- An authorized Owner may set another start (e.g. 04:00).
- Tokens, finance, reports, day close and day locks all use it.
- Historical reporting is preserved.

## 1. Model

**Calendar.** An outlet's calendar is a list of effective-dated rules (`OutletDayRule`): from business date
`effectiveFrom` on, a day starts at `startsAt` ("HH:MM") in `timezone`. An outlet with no rows has the pre-V6 calendar:
days run from local midnight to midnight in `Outlet.timezone`. The default is therefore 00:00, and an existing
restaurant sees no change.

**Day boundaries.**

- Day *D* starts at `startsAt` of the rule governing *D*, on calendar date *D*, in that rule's zone.
- Day *D* ends where *D+1* starts. Days are contiguous by construction: no gap, no overlap.

**Day membership.** An instant belongs to the latest business date whose start is at or before it
(`domain/time.ts toBusinessDate`). With 04:00:

| Local time on 13 Nov | Business date |
|---|---|
| 00:00 | 12 Nov |
| 01:30 | 12 Nov |
| 03:59 | 12 Nov |
| 04:00 | 13 Nov |

**Daylight saving.**

- A start time that does not exist on a day (spring forward) resolves to one fixed instant.
- A start time that occurs twice (fall back) also resolves to one fixed instant.
- Membership and ranges use the same function, so they always agree. Tests cover New York 02:30 and 01:30, London 01:00
  and Lord Howe (30-minute DST).

## 2. Changing the calendar (`businessDay.scheduleDayRuleTx`)

**Who.**

- Only `outlet.structure` (Owner or Admin). Exposed as `businessDayStartsAt`, plus an optional
  `businessDayEffectiveFrom`, on `PATCH /api/master/outlets/:id`.
- A Manager is refused.
- A timezone change is scheduled the same way.

**When.**

- The default effective date is the earliest valid business date, normally tomorrow.
- An explicit date must be after today's business date.
- A change is refused (409) when:
  1. the new boundary is already in the past (possible with a large zone change);
  2. the day before the effective date, or any later day, is closed (`DayClose` latest revision `CLOSED`). The default
     search skips such days;
  3. any affected day would last less than 1 hour or more than 48 hours.

**Invariant.** Only boundaries still in the future are ever moved. **No recorded instant changes its business date.**
Past orders, payments, tokens (whose `tokenDate` is also stored), day closes, locks and reports keep their dates. The
transition day absorbs the difference: a change from 00:00 to 04:00 makes the day before last 28 hours.

**Pinning.** The first change of an outlet inserts a rule from `0000-01-01` with the calendar it had until then
(midnight in its zone at that moment). After that, changing `Outlet.timezone` cannot reinterpret history.

**Pending changes.**

- At most one change is pending. A new request replaces it, and a request back to the start in force today cancels it.
- A pending rule has never governed any instant, so deleting it changes nothing that has been recorded.
- Every schedule and cancel is audited (`AuditLog`, entity `OutletDayRule`).

**Timezone changes.**

- `Outlet.timezone` updates at once: clocks, labels and quiet hours use it.
- Business-day boundaries follow it only from the effective date.
- Before V6, a zone change silently re-dated every past day.

## 3. Consumers

### Business day (the calendar)

| Area | Code |
|---|---|
| Order token date | `orderToken.ts` → `domain/token.tokenBusinessDate` = `toBusinessDate` |
| Day close, day locks | `dayLock.ts`, `moneyDesk.ts` (via `outletBusinessDay`) |
| Finance / reconciliation / manual sales / production worksheet / wastage | `outletBusinessDay` |
| Report and finance date filters (P&L, exports, reports) | `resolveDateFilters` (business mode) |
| Daily costing, department costing | `outletCalendar` |
| Dashboard "today", Manager app "today", insights windows | `outletDayCalendar` / `outletCalendar` |
| POS nightly re-pull ("yesterday") | `scheduled.ts` |
| Daily digest | each outlet over its own business day of the date |
| Analytics daily sales (SQL) | `outletDayShifts`: per-outlet pieces with shift = zone offset − day start. Rule changes are exact; within a piece the zone offset is taken once (the existing DST approximation for SQL bucketing) |
| Org-wide filters | the single active outlet's calendar; with several outlets, midnight in `Organization.timezone` (documented: outlets may disagree on when a day starts) |

### Calendar date (deliberately unchanged)

| Area | Reason |
|---|---|
| Tax invoice date, tax summary (`resolveDateFilters(..., "calendar")`), accounting vouchers | Statutory: a GST document is dated by the calendar |
| Expiry dates | Calendar dates printed on stock |
| Roster, attendance, leave | Staff calendar |
| Reservations day view | Bookings are made for calendar dates |
| Quiet hours, digest hour, job claim keys | Wall-clock scheduling |
| Hour-of-day analytics | Clock hour |
| Invoice financial year | Calendar FY (April–March) |

## 4. Defect fixed on the way

`GET /api/finance/tax-summary` parsed date-only `from`/`to` as UTC midnight, which is 05:30 IST. As a result, invoices
issued between 00:00 and 05:29 IST on the first day were left out of the period. Because `to` also meant the start of
its day, the whole last day was dropped as well. It now uses whole calendar days in the outlet's or the organization's
zone. No screen sends dates to this route today; only the API does.

## 5. Migration and backward compatibility

- **`20261113110000_business_day_rules`** (SQLite and PostgreSQL) creates `OutletDayRule` and inserts nothing. Because
  outlets without rows keep midnight days, every business-day result is identical until an Owner schedules a change.
  The only intended behaviour changes are three fixes:
  - the tax-summary date fix in section 4;
  - the digest now sums each outlet in its own zone (before, it used the organization's zone; identical when they
    match);
  - day-by-day iteration in department costing now steps by date instead of "end + 1 h".
- **Rollback.** The previous release ignores the table. If a 04:00 rule was already in force, the old release would
  read those days as midnight days again. This is the only rollback effect, and it is reporting-only (stored token
  dates are unaffected).
- **Token migration.** The uncommitted token migration `20261113120000_order_tokens` no longer adds
  `Outlet.businessDayStartsAt`: the calendar replaces it. It has never been applied anywhere outside disposable test
  databases.

## 6. Tests

| File | What |
|---|---|
| `tests/domain/business-day-calendar.test.ts` | Pure: backward-compatible equivalence over a year in 7 zones; 00:00, 01:30, 03:59, 04:00; contiguity and membership for 7 calendars across DST; effective-dated changes of start and zone leave every earlier instant unchanged; an empty day is refused |
| `tests/db/business-day-rules.test.ts` | Database (SQLite + PostgreSQL): legacy outlets unchanged; a 04:00 outlet; statutory mode; scheduling, replacing, cancelling, pinning; refusal of past dates, closed days and boundaries already past; Manager refused, Owner allowed, audited; timezone change effective-dated; tenant isolation (404); day lock on the 04:00 day; analytics bucketing |
| `tests/db/token-business-day.test.ts` | Token date equals finance day and report range at 00:00 and 04:00 outlets (8 instants); tokens restart at the business day, not midnight. **Committed with the token feature** |
