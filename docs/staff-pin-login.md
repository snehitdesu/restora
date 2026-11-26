# Staff PIN login on a shared till

A counter PC, bar screen or kitchen display is used by several people in a shift. Typing a password in front of guests is slow and leaks the password to anyone watching. A **till PIN** lets a person already on the restaurant's staff take over an **enrolled terminal** by picking their name and entering a short PIN. It is not a second way to sign in from a personal phone or laptop.

This is the contract the code implements (`src/server/auth/staffPin.ts`, `src/app/api/auth/pin/[[...path]]/route.ts`, `src/features/pos/components/PinLockScreen.tsx`). Verified by `tests/auth/staff-pin.test.ts` (server) and `tests/ui/pin-lock.test.tsx` (UI). Nothing here is a substitute for a password.

## What a terminal is

A **terminal** is one browser the owner or a manager enrolled, at one outlet, from that device itself.

- Enrolment lives under **Settings → Terminals**. It needs a fresh password step-up (`settings.manage`) and `outlet.manage` at that outlet.
- The browser receives an httpOnly `aharos_terminal` cookie (365 days). Only the SHA-256 of the token is stored. The raw token is never shown again.
- PIN sign-in, user switching and in-place approvals are **refused** without a valid, unrevoked, unexpired terminal cookie for that outlet. A PIN alone never signs anyone in anywhere else.
- Enrol only devices the restaurant controls. A personal phone or laptop should keep using passwords.

## What a PIN is

- 4–8 digits. Weak values (`0000`, `1111`, `1234`, a run, a palindrome, obvious keypad patterns) are refused.
- Stored as bcrypt (cost 10) of `userId:pin`, so two people with the same PIN do not share a hash.
- **Never stored in plaintext.** Audit rows (`PIN_SET`, `PIN_RESET`, `PIN_LOGIN`, `PIN_FAILED`, …) record who and when, never the PIN.
- Each person sets their own under **Account → Security**, confirmed by their **password**. A PIN session cannot set or change a PIN (sign in with the password first).
- A manager or owner of a **strictly higher role** can set a new PIN or remove one from **Staff → PIN**, after a `staff.manage` password step-up. Nobody resets their own this way. Equal ranks cannot.

## Taking over

On an enrolled till:

1. The person on the till taps **Lock** (POS bar) or opens `/lock`. That **ends their session** (`/api/auth/pin/lock`). The terminal cookie stays.
2. The lock screen lists this outlet's **active** staff who have a usable PIN, by **name and role only** (never e-mail).
3. They pick their name, enter the PIN on the keypad (or a hardware keyboard). `/api/auth/pin/switch` opens a new **PIN session** bound to that terminal and ends the session the browser was holding.
4. Wrong PIN, no PIN, unknown person, other outlet, other organization, missing or revoked terminal: one uniform message, **“PIN incorrect”**, and the same timing. Five failures lock the PIN for 15 minutes; ten disable it until a manager resets it. Rate limits: 120 attempts / 15 min per terminal, 200 / min per IP.

The order on screen is not tied to the person: the next cashier sees the same open bill. Payments, discounts and voids still use **that person's** permissions.

## Sign-in timing: idle sign-out and counter auto-lock (2026-11-22)

The Owner sets both under **Settings → Organization → Sign-in and counter lock** (password step-up; audited as
`OrganizationSignInTiming`). Code: `src/server/auth/signInTiming.ts`, `src/server/services/signInTimingSettings.ts`.

- **Sign out after no use for**: Standard (the deployment's `SESSION_IDLE_TIMEOUT_SECONDS`, 15 minutes by default),
  15 or 30 minutes, 1, 4, 8 or 12 hours. There is no "never". Enforced on the server on every request
  (`session.validateSession`); a change applies to sessions already open. The deployment may cap it with
  `SESSION_IDLE_MAX_SECONDS` (default 12 hours); a capped choice is labelled on the screen.
- **Lock counters after no use for**: Never (default), 2, 5, 10 or 30 minutes. Only on the POS of a browser enrolled
  as a terminal. It uses the Lock button's path (session ended on the server, PIN screen shown), so it adds no new way
  in. It never locks while a bill is being entered or paid: unsent cart lines exist only in the browser. Sent and held
  orders are on the server and survive a lock.
- **Where an ended session lands**: on an enrolled terminal where at least one person can use a PIN, `/login`
  forwards to the PIN lock screen (`staffPin.counterLockPath`), keeping the return path; "Sign in with a password
  instead" adds `?password=1`. Any other browser keeps the password form.
- **Unchanged**: refunds, voids, staff and settings changes still need the account password (`auth/reauth.ts`); a PIN
  never satisfies them.

## A PIN session is weaker than a password session

| Action | PIN session | Password session |
|---|---|---|
| Take orders, send to kitchen, take payment | yes, if the role allows | yes |
| Apply a discount within the role's limit | yes | yes |
| Refund, cancel an order, restore a backup, change settings, change staff, change a PIN | **password step-up still required** | password step-up |
| Approve someone else's over-limit discount in place | yes, at this terminal, if they outrank the requester and hold the permission | n/a (they can apply it themselves) |

A PIN **never** satisfies `REAUTH_SCOPES`. The grant is bound to the current user and a password; switching user drops it.

## In-place manager approval (discounts)

The cashier's limit (default 5 %) is enforced on the whole bill. Above it the server answers `403` with machine-readable `DISCOUNT_LIMIT` details (`approvalScope: "order.discount"`, `targetId` = the order).

On an enrolled terminal the till then asks a manager to approve **in place**:

1. The manager picks their name (same profile list) and enters their PIN.
2. `/api/auth/pin/approve` issues a **one-shot** token (120 s, bound to this terminal, this order, this requester, this scope). Self-approval, equal rank, missing permission, or a manager whose own limit is still too low is refused.
3. The original discount request is retried with `approvalToken`. The acting service (`discountGuardTx`) **consumes** the token in the same transaction, **rebuilds the approver's access from the database**, and re-checks the limit against the **approver**. An approver who lost the role in those 120 seconds is refused.
4. The audit names both people (`PIN_APPROVAL_GRANTED` / `USED`, and the order's `policy.approvedById`).

Off a terminal the cashier is told to ask a manager to apply the discount from their own sign-in. A used, expired, foreign-terminal or wrong-scope token is refused. The token is not a session and not a step-up grant.

## Lost, stolen or replaced device

1. On any other signed-in computer, **Settings → Terminals → Revoke**. That ends every PIN session opened from the lost device and the terminal cookie stops working.
2. Enrol the replacement from the replacement itself.
3. If a PIN may have been watched, reset it from Staff (and ask the person to change it under Account → Security).

Revoking a terminal does **not** end password sessions. Deactivating a person deletes their PIN and ends their PIN sessions; reactivation does not revive the PIN — they set a new one.

## Forgotten PIN / locked PIN / disabled PIN

- **Locked** (5 wrong tries): wait 15 minutes, or a manager resets it.
- **Disabled** (10 wrong tries): a manager must set a new PIN. The person can also set a new one themselves from Account → Security after signing in with their password.
- **Forgotten**: manager sets a temporary PIN in person; the person changes it immediately. Do not write PINs down in chat or e-mail.
- **Owner locked out of the till**: the owner still has the password sign-in (`/login`) and recovery codes. A PIN is never the only way into the restaurant.

## Recovery that is *not* a PIN

A forgotten **password** is still: a manager-issued setup/reset link, a verified-email reset, or (owners) recovery codes. See `docs/security.md`. Losing a PIN is an inconvenience; losing the owner password without recovery codes is a lockout.

## Offline and desktop trust limits

RESTORA Desktop is a local Next.js on loopback with its own SQLite. A till PIN on the desktop is checked against **that** database.

- **The PIN is short.** Anyone who steals the database file can brute-force every PIN offline (bcrypt slows this, it does not stop it). Mitigations that actually apply: the desktop data directory is DPAPI-protected on Windows; backups are encrypted with a key kept apart from the backups; terminals are restaurant-owned devices, not laptops that leave the building; lockout and rate limits stop **online** guessing.
- **A stolen enrolled browser** (the cookie) is a till until revoked. Treat a missing counter PC as a lost terminal: revoke it the same day.
- **Clock skew.** Lockouts, approval expiry and the terminal TTL use the process clock. A PC whose clock is wrong can lock people out early or accept an approval that should have expired. Keep Windows time synchronized. Do not claim hardware-clock verification from tests.
- **Split-brain (paired desktop + hosted).** PIN records live in whichever database the till is using. They do **not** replicate through Cloud Sync today. A PIN set on the desktop is not on hosted, and the reverse. Enrol terminals and set PINs on the machine the shift will use. Do not assume a hosted PIN works on the counter PC until that is built and tested.
- **No claim of “offline biometric”, TPM-bound PIN, or smart-card.** None of that is implemented.

## What this is not

- Not MFA. A stolen password still opens `/login` from any browser.
- Not a manager override for refunds, voids, restore, or settings. Those stay password step-up.
- Not a way to share one account. Each person has their own user, PIN and audit trail.
- Not live SBI UPI, and not a reason to weaken discount limits so tests pass.

## Operational checklist (first restaurant)

1. Owner signs in with the password, sets a till PIN under Account → Security, prints recovery codes if they have not.
2. On the counter PC (and only there), Settings → Terminals → Enrol this device, name it (“Counter till”).
3. Each cashier and manager sets their own PIN the same way (or the owner sets a temporary one from Staff and they change it).
4. Confirm: Lock on the POS → pick a name → PIN → the open bill is still there → a refund still asks for the **password**.
5. Confirm: a cashier's 10 % discount on an enrolled till offers manager PIN approval; the same discount off that till does not.
6. Write the lost-device steps next to the till. Practice a revoke once on a spare browser, not on the live till during service.

## Repeating the disposable acceptance seed

`scripts/pin-accept-seed.ts` creates three synthetic people in whatever SQLite file `DATABASE_URL` names. It refuses a non-file URL, a path outside this worktree, `pin-accept.db` (the E-21 evidence file), `dev.db`, and `build-scratch.db`. The random password is written only to a gitignored `*.credentials.json` beside that database. The script prints `seeded`.

```
$env:DATABASE_URL = "file:C:/absolute/path/to/this/worktree/prisma/pin-manual.db"
npx prisma migrate deploy
npx tsx scripts/pin-accept-seed.ts
```

Do not point it at `prisma/pin-accept.db`.
