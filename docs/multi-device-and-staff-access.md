# One restaurant, every device: accounts, staff and sessions

How the Owner and staff use the same restaurant from several devices, how staff are added, and what the hosted
and the desktop editions each are. Code: `src/server/auth/` (`session.ts`, `login.ts`), `src/server/services/staff.ts`,
`src/server/services/staffInvite.ts`, `scripts/bootstrap-owner.ts`. Tests: `tests/auth/multi-device.test.ts`,
`tests/auth/session-security.test.ts`, `tests/domain/staff-invite.test.ts`, `tests/auth/bootstrap.test.ts`,
`e2e/multi-device.spec.ts`, `e2e/password-lifecycle.spec.ts`.

## The short version

- **Create the restaurant once, create the Owner once, add each person once.** An account belongs to the
  restaurant, never to a device. A device never owns a restaurant.
- **Sign in from any device with a browser**: Windows PC, laptop, MacBook, Android phone, iPhone, tablet. Each
  sign-in is its own session. Signing in somewhere else does not sign you out anywhere.
- **Everyone sees the same data**, because every device talks to the same server and the same database. An order
  taken on the till is on the kitchen screen and in the Owner's finance view without any synchronization step.
- This describes **hosted RESTORA** (`https://restora-download.antideploy.app`, PostgreSQL). **RESTORA Desktop is a
  separate, self-contained restaurant on one computer** (below). The two do not share data today.

## Two editions, two databases

| | Hosted RESTORA | RESTORA Desktop |
|---|---|---|
| Where it runs | The hosted server; opened in any browser | One Windows computer; its own window |
| Database | PostgreSQL on the server | A SQLite file on that computer |
| Who can reach it | Any authorized device with internet | That computer only (`127.0.0.1`) |
| First Owner | `npm run bootstrap:owner` by the operator (below) | The first-run wizard |
| Multi-device | Yes | No: one computer (staff share it with PINs / separate sign-ins) |

**The same email in both is two different accounts.** A desktop Owner `owner@cafe.example` and a hosted Owner
`owner@cafe.example` have separate passwords, separate recovery codes and separate restaurants. Nothing merges
them, and nothing should: merging on an email match would hand one restaurant's data to whoever controls the
other. Moving a desktop restaurant to hosted is a deliberate migration, not a sign-in (see
`docs/cloud-sync-status.md`).

## First Owner of the hosted restaurant (one time)

There is deliberately no web page or API that creates the first Owner. The operator runs the bootstrap once
against the **empty, migrated hosted database**:

```
# on the operator's machine, with DATABASE_URL pointing at the hosted PostgreSQL (from the deployment's secrets;
# never paste it into a file in the repository, a chat or a ticket)
set BOOTSTRAP_ORG_NAME=...           the restaurant's legal / trading name
set BOOTSTRAP_OUTLET_NAME=...        e.g. Main
set BOOTSTRAP_OUTLET_CODE=...        1-20 of A-Z 0-9 _ -   e.g. MAIN
set BOOTSTRAP_OWNER_NAME=...
set BOOTSTRAP_OWNER_EMAIL=...
npm run bootstrap:owner -- --expect-provider postgresql
```

- `--expect-provider postgresql` makes the script refuse, before it asks for the password, unless `DATABASE_URL`
  is a PostgreSQL database. It can therefore never initialize a desktop SQLite file by mistake (and
  `--expect-provider sqlite` protects the reverse). It prints the kind of database only, never its address.
- The password is typed at a hidden prompt (or piped with `--password-stdin`). It is checked against the password
  policy, stored only as a bcrypt hash, and never printed or logged.
- It creates exactly one organization, its first outlet, the Owner user and an organization-wide `OWNER`
  membership, in one transaction, and writes a `BOOTSTRAP` audit row.
- It **refuses if any organization or user already exists** (exit code 2), so it cannot create a second
  restaurant or a second first-owner, and running it twice is harmless.
- Exit codes: 0 created, 1 bad configuration / wrong database kind / rejected password, 2 already initialized,
  3 unexpected error.

After it succeeds the Owner signs in at `/login`, opens **Account security**, generates recovery codes, confirms
the email address, and adds a second Owner if the business has one. Until someone runs this, nobody can sign in
to the hosted restaurant.

**Status: not run by engineering.** Creating the production Owner needs the real owner's details and is a
production change; it waits for explicit approval.

## Signing in on several devices

- Every sign-in creates a new session: a random 256-bit token in an `httpOnly`, `SameSite=Lax`, `Secure` cookie.
  The server stores only its SHA-256. The token carries no user data and is not tied to the device, the browser
  or the IP address; those are recorded for the audit log only.
- There is **no limit of one session per account** and no "device registration". The only session a sign-in ends
  is the one that browser already held (so an old cookie copied from that browser stops working).
- Roles, outlets and permissions are read from the database on every request. A phone gets exactly what the PC
  gets for the same account; nothing is cached in the cookie.
- A confirmation for a sensitive action (refund, staff change, settings) belongs to the session that entered the
  password. Confirming on the PC does not unlock the phone.

What ends a session:

| Event | Effect |
|---|---|
| Sign out | That device only |
| 15 minutes without activity (`SESSION_IDLE_TIMEOUT_SECONDS`) | That device only (kitchen displays are exempt while they poll) |
| 7 days since sign-in (`SESSION_TTL_SECONDS`) | That device only |
| You change your password | Every **other** device of your account; the one you used stays signed in |
| Password reset link, recovery code or support-authorized recovery | **Every** device of that account |
| The account is deactivated | Every device of that account, at once |
| A till terminal is revoked | Every PIN session opened from that terminal |

Sign-in attempts are limited per account (10 per 15 minutes) and per address (50 per minute), counted on the
server, so more devices never mean more guesses. With more than one server instance set
`RATE_LIMIT_STORE=database`.

## Adding staff

People > Staff > **Add staff**:

1. Name, email, optional phone.
2. Role and scope: an outlet role (Manager, Cashier, Kitchen, Captain, Store, Accountant) at one outlet, or an
   organization-wide role. The server checks that you may grant that role at that scope: nobody can grant more
   than they hold, an Admin cannot create an Owner, and outlet roles create no accounts at all.
3. **Add**, then confirm your own password (a fresh confirmation is required for staff changes).
4. A **one-time setup link** is shown once. Copy it and send it to the person privately (WhatsApp, SMS, in
   person). It is valid for 72 hours and works once.
5. The person opens the link **on their own phone or computer**, chooses a password and signs in. They land in
   your restaurant with exactly the role and outlet you chose.

About the link:

- It is `https://<the app's public address>/set-password#token=...`. The secret is in the part after `#`, which
  browsers never send to a server or write to access logs, and the page removes it from the address bar at once.
  The link never contains a password, and nobody ever sees the person's password.
- Only a SHA-256 of the token is stored. The server never returns the link again; **Password link** issues a new
  one, which cancels the old one. **Cancel link** revokes a waiting link immediately.
- The Staff list shows what became of each person's latest link: waiting (with expiry), used, expired, cancelled.
- Audit: `CREATE` (the account, role and outlet), `PASSWORD_LINK`, `PASSWORD_LINK_REVOKED`, `PASSWORD_SET`.
  Tokens and passwords are never in the audit log.

### The address the link is built on: `PUBLIC_BASE_URL`

`PUBLIC_BASE_URL` is the https origin people use to reach the app. Hosted production:
`https://restora-download.antideploy.app`.

- It is a **server setting** read at run time (never sent to the browser as configuration, never taken from a
  request's `Host` header: a forged header must not be able to put someone else's address into a credential link).
- At start-up a hosted server refuses a value that is not a valid `https://` URL (plain `http://` is accepted for
  `localhost` only, for local testing). A trailing slash or path is ignored: only the origin is used.
- The copyable link uses it when it is set. When it is not set, the screen falls back to the address the Owner's
  own browser has open, which is correct whenever the Owner reached the app at its public address.
- **A value set on the deployment platform exists only in that deployment.** A local development server
  (`localhost:3260` and similar) and the installed desktop app do not have it. The message *"The public address of
  this app (PUBLIC_BASE_URL) is not set"* on a local preview is therefore expected and says nothing about
  production.
- On **RESTORA Desktop** there is no public address: a link reads `http://localhost:<port>/...` and the dialog
  says plainly that it only opens on that computer. The person sets their password there.

### Invitation by e-mail

E-mail is optional. The setup link always works without it.

- An invitation can be e-mailed only when **both** are true: the app has a public address (`PUBLIC_BASE_URL`), and
  an e-mail provider is connected under Settings > Integrations > Messaging (Resend, with the restaurant's own API
  key and verified sender).
- The Staff screen checks this **before** you click (`GET /api/staff/invite-options`). When e-mail is not
  available, the **Invite** button and the "E-mail them the invitation" box are disabled, and the screen says why
  and what to do instead. Nothing is ever reported as e-mailed unless the provider accepted the message.
- If the provider rejects the message, the dialog says the e-mail was not sent, shows the provider's reason, and
  still gives you the link to copy. The outbox records the attempt (recipient masked, outcome) and never the link.
- Password-reset e-mail and security notices can additionally use the server's own Resend settings
  (`RESEND_API_KEY`, `RESEND_FROM`); see `docs/password-recovery.md`. Staff invitations use the restaurant's
  connected provider.

**Status in production:** no e-mail provider credentials are configured by engineering, and none were invented.
Until the Owner connects one, staff are onboarded with the copyable link.

## What was tested

| Claim | Test |
|---|---|
| Four concurrent sessions of one Owner; none ends another; one account, one organization | `tests/auth/multi-device.test.ts`, `e2e/multi-device.spec.ts` DEV-001 |
| A change on one device is read on the others (settings, orders, kitchen tickets, takings) | `multi-device.test.ts`, DEV-003 |
| Step-up confirmation is per session | `multi-device.test.ts`, `tests/auth/session-security.test.ts` |
| Sign-out ends one device; replayed cookie refused | `multi-device.test.ts`, DEV-004, `e2e/session.spec.ts` |
| Password change ends the other devices only | `multi-device.test.ts`, `e2e/password-lifecycle.spec.ts` PWD-003 |
| Deactivation ends every device | `multi-device.test.ts`, DEV-005 |
| Another organization reaches nothing | `multi-device.test.ts`, `tests/auth/auth-matrix.test.ts`, `tests/api/route-authz-sweep.test.ts` |
| Sign-in throttling across devices | `multi-device.test.ts`, `tests/auth/auth-matrix.test.ts` |
| Setup link: single use, expiry, revocation, role limits | `tests/auth/password-lifecycle.test.ts`, `e2e/password-lifecycle.spec.ts`, DEV-002 |
| Link origin, e-mail availability, provider failure | `tests/domain/staff-invite.test.ts` (I1-I4, J1-J4) |
| Bootstrap refuses a non-empty database and the wrong kind of database | `tests/auth/bootstrap.test.ts` |

See the release notes / readiness report for which of these have been executed on which database.
