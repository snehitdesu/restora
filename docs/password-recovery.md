# Password recovery

How anyone gets back into RESTORA after losing a password, on the installed desktop app and on the hosted
deployment. Code: `src/server/auth/` (`account.ts`, `passwordTokens.ts`, `accountMail.ts`, `recoveryCodes.ts`,
`assistedRecovery.ts`). Tests: `tests/auth/password-*.test.ts`, `tests/auth/owner-recovery.test.ts`,
`tests/auth/assisted-recovery.test.ts`, `tests/desktop/rc1-owner-recovery.test.ts`,
`desktop/e2e/recovery.spec.ts`. Adding staff and using several devices: `docs/multi-device-and-staff-access.md`.

## The four ways back in

| Who | Way | Where | Needs |
|---|---|---|---|
| Anyone with a confirmed email | Reset email | Sign in › Forgot password | email delivery set up (below) and a confirmed address |
| Staff (and admins) | Password link from someone above them | Team › Password link | an Owner, Admin or Area manager who is signed in |
| Owner | Recovery code | Sign in › Forgot password › Use a recovery code (`/recover`) | one of the 10 codes saved at setup or from Account security |
| Owner with none of the above | Support-authorized recovery | Sign in › Forgot password › Recover with RESTORA support (`/recover/support`), or the desktop menu RESTORA › Owner Account Recovery | RESTORA support (runbook below) |

Every path ends the same way: the password hash is replaced, **every session of that account is signed out**,
every outstanding password link is cancelled, and an audit row is written. No path creates an account, changes
a role, or touches restaurant data.

## Reset email

- Token: 32 random bytes, handed out once; only its SHA-256 is stored (`PasswordToken.tokenHash`). Valid 1 hour,
  single use (atomic `usedAt IS NULL` update), cancelled when a newer link is issued or the password changes.
- Only sent to an **active account with a confirmed address** (`User.emailVerifiedAt`; confirm it from Account
  security). The public answer is identical for every email address and is returned before the lookup runs, so
  neither the text nor the timing says whether an account exists. It never says an email "was sent".
- Rate limits: 5 requests per email per hour, 20 per IP per 15 minutes; completing a link 20 per IP per 15 minutes.
- If the provider rejects the message the link is cancelled at once and `PASSWORD_RESET_DELIVERY_FAILED` is
  audited (`PASSWORD_RESET_DELIVERED` on success).
- The forgot-password page says truthfully whether email is set up. When it is not, it points to the other ways.

### Who sends the email

1. **Server settings** (hosted): `RESEND_API_KEY`, `RESEND_FROM` (a sender verified in Resend) and
   `PUBLIC_BASE_URL` (https origin of the app; the link's host). All three or none: a partial set stops the
   server at start-up with the names of what is missing. Set them as deployment secrets, never in the repository.
2. **The restaurant's own provider** (how a desktop sends mail): Integrations › Messaging › connect Resend with
   the restaurant's API key and sender. The key is stored encrypted and used for reset email, address
   confirmation and security notices when the server settings are absent.

On the desktop the link in the email points at the app's own address (`http://localhost:<port>`), which only
opens on the RESTORA computer. The message therefore also carries a **reset code**: on the RESTORA computer open
Forgot password › Enter a reset code and paste it.

Resend (https://resend.com) is the provider: the existing integration, an HTTPS API (no SMTP port to open), and
the same adapter for both editions.

## Password links issued from Team

- Who may issue or cancel one: whoever may manage that person's access. Owner: everyone else. Admin: everyone
  below Admin. Area manager: outlet staff. Outlet roles (Manager, Cashier, Chef, ...) issue none: since
  2026-11-03 staff accounts belong to the Owner. Nobody issues one for themselves. A fresh password confirmation
  is required (`staff.manage` step-up).
- SETUP link (never signed in): 72 hours. RESET link: 1 hour. Single use; a new link cancels the previous one.
- The link is shown once to the person who issued it (copy it and pass it on privately), or e-mailed with
  "Invite" when an e-mail provider is connected.
- The Team list shows what became of each person's latest link: waiting (with expiry), used, expired or
  cancelled. "Cancel link" revokes a waiting link at once (`PASSWORD_LINK_REVOKED` in the audit log). The token
  itself is never shown again and never stored.

## Owner recovery codes

- 10 codes, 80 bits each (`XXXX-XXXX-XXXX-XXXX`), shown once: by the desktop setup wizard, or from Account
  security › Recovery codes (needs a fresh password confirmation). Only a SHA-256 bound to the owner's user id is
  stored. A new set deletes the old one. Each code works once.
- Redeeming (`/recover`): email + one code + new password. 10 attempts per IP per 15 minutes, 5 per email per hour.
- Account security warns an owner who has no codes, few codes left, an unconfirmed email or no second owner.

## Support-authorized Owner recovery (legacy installs, lost codes)

For an Owner who has no codes, no working email and no second owner. Example: a restaurant that installed
1.0.0-rc.1 (which had no recovery codes), forgot the Owner password, and then updated.

### How it works

1. The Owner opens **Recover with RESTORA support**, enters the owner email and gets a **request code**
   (26 characters). Nothing about the account changes. The code is valid for 72 hours.
2. The Owner contacts RESTORA support with the request code and the owner email.
3. Support **verifies that the person is the restaurant's owner** (see the checklist), then signs the request on
   the support computer. The result is an **authorization code** (about 110 characters).
4. The Owner enters the authorization code and a new password. The app verifies the signature against the public
   key compiled into it and replaces the password.

Why this is safe to offer without a login:

- The request code is inert. Only a signature from the support key turns it into access, and that key is not in
  the app, the database or any deployment. A person at the restaurant's computer, or with a copy of its
  database, cannot produce one.
- An authorization is bound to one request (a random nonce that exists only in that installation's database),
  one owner email and an expiry time. It works once. Wrong codes are rate limited and audited; they never close a
  request and a new request never cancels an older one, so nobody who merely knows the owner's email can keep the
  owner locked out (a 512-bit signature leaves nothing to guess).
- It only works for an active organization-wide Owner. It can not create an owner, promote anyone, or act on a
  manager's or cashier's account.
- It does not go through first-time setup and can not create a second restaurant or owner: the organization and
  user rows are untouched except for the password hash. Old recovery codes are deleted (nobody knows where they
  are); the Owner makes a new set after signing in.
- Audit trail in the restaurant's database: `OWNER_RECOVERY_REQUESTED`, `OWNER_RECOVERY_FAILED`,
  `OWNER_RECOVERY_COMPLETED` (with the id of the key that authorized it and a fingerprint of the authorization).
  Support's own ledger records every authorization with the same fingerprint. A confirmed owner address is
  e-mailed when a request is made and when the password changes.

### Support runbook

Setup, once:

```
node scripts/owner-recovery/keygen.mjs --out <folder that is NOT in a repository or a synced drive>
```

Keep `owner-recovery-private.pem` on the support computer only (ideally encrypted: set
`RESTORA_RECOVERY_KEY_PASSPHRASE` when creating it, and keep an offline backup). The printed public entry goes
into `src/server/auth/ownerRecoveryKey.ts`; it takes effect in the next release. Losing the private key means no
recoveries until a release with a new key ships. A leaked private key must be replaced by a release that removes
its public key.

For each request:

1. **Verify the owner. Do not skip this, whatever the urgency.** At least two of:
   - call back the phone number on the customer record (not a number the caller gives you now);
   - a reply from the email address on the customer record or invoice;
   - the purchase / onboarding record matches the restaurant name, GSTIN and the person's ID;
   - for an on-site visit, the person is known to the onboarding engineer.
   Take the owner email **from the customer record**. If it differs from what the caller says, stop.
2. Sign:
   ```
   node scripts/owner-recovery/authorize.mjs --key <owner-recovery-private.pem> \
        --request <request code> --email <owner email from the record> --hours 24 --ticket <reference>
   ```
   Type `YES` when asked. The authorization code is printed; the ledger (`owner-recovery-ledger.jsonl`, next to
   the key) gets one line.
3. Send the authorization code to the owner over the verified channel. It is useless to anyone who is not at
   that installation with that open request.
4. Ask the owner to sign in and open Account security: generate recovery codes, confirm the email address, and
   consider adding a second owner.

If the code is refused: it was typed wrong, the request is older than 72 hours, the authorization has expired,
or the email is not that installation's owner email. Attempts are limited to 5 per hour per email.

### How the desktop end-to-end test signs without the support key

`desktop/e2e/recovery.spec.ts` drives the real desktop app through a recovery on synthetic data. The support
private key is never used by a test. The suite creates a throwaway key pair with `keygen.mjs` in a temp folder
outside the repository, copies the unpacked build (`build/desktop`) there, and replaces the compiled-in public key
**in that copy only**. It signs with `authorize.mjs` and the throwaway key, then proves that the unmodified build
refuses the same kind of authorization, checks that the repository's build is byte-for-byte unchanged, and
deletes the temp folder (key, ledger, patched copy, data) and verifies it is gone. No switch, environment variable
or file was added to make a build trust another key. A packaged build cannot be tested this way and the suite
skips for it.

### What is deliberately not offered

- No "reset the owner on this machine" button, no master code, no environment variable or file that switches
  recovery on: each would let whoever sits at the till take the owner account.
- No direct database edits. A recovery that bypasses the app leaves no audit row and no session revocation.

## Deployment checklist for email

Hosted (Antideploy application `restora-website`), as secrets:

| Variable | Value |
|---|---|
| `RESEND_API_KEY` | a Resend API key with sending access (`re_...`) |
| `RESEND_FROM` | `RESTORA <no-reply@your-verified-domain>` |
| `PUBLIC_BASE_URL` | `https://restora-download.antideploy.app` (already set) |

Then confirm an address from Account security (that sends a real message) and request a reset for it.
Readiness (`/api/health/ready`) and the start-up log name any setting that is missing or malformed.
