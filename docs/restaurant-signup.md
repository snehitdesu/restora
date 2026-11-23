# Restaurant sign-up (`/signup`)

A new restaurant's owner creates a RESTORA workspace from the website, without an operator, a terminal command or
another restaurant's help. Staff are still added by their owner (Team → invite); sign-up is only for a new restaurant.

## What the owner does

1. Sign-in page → **Create a restaurant workspace** (`/signup`).
2. Restaurant or organization name, first outlet name, their name, their email → **Send confirmation link**.
3. Open the emailed link (`/signup/complete#token=…`, works once, 24 hours). "Send the link again" replaces it.
4. Choose and repeat a password (RESTORA's normal password rules).
5. RESTORA creates the workspace and signs them in; the existing onboarding (`/setup`) takes over.

Created in one database transaction: the organization (INR, Asia/Kolkata), its first outlet (internal code made by
the server from the outlet name), the owner (active, email verified, password hashed with RESTORA's hasher), an
organization-wide OWNER membership and a `SIGNUP` audit row. Nothing is created before step 4.

## Operator setup (one time, on the hosted server's environment — for Railway: service `restora-app`, Variables)

1. Email first. These three must work (check by sending yourself a password-reset email from `/forgot-password`):
   - `RESEND_API_KEY` = an API key from resend.com (`re_…`)
   - `RESEND_FROM` = a sender on a domain verified in Resend, e.g. `RESTORA <no-reply@your-domain>`
   - `PUBLIC_BASE_URL` = the site's https address, e.g. `https://restora-app-production.up.railway.app`
2. Then open sign-up: **`RESTORA_SIGNUP_ENABLED=true`**. Redeploy (Railway does this when a variable changes).

Closed is the default. To close it again, delete the variable or set it to `false`; links already sent stop working
(their page says sign-up is closed). Without working email the page says "temporarily unavailable" and nothing is
stored. Never on RESTORA Desktop (one restaurant's own computer). The release with this feature adds one migration
(`20261124100000_owner_signup`); a production deploy needs the usual `RESTORA_MIGRATION_TARGET` and
`RESTORA_PRE_MIGRATION_BACKUP` records for it.

## Security notes

- Public routes `/api/auth/signup/{request,check,complete}`: same-origin only, small body caps, strict input (an
  `organizationId`, `userId`, `role` or anything unexpected is refused), rate limits per IP (10 requests / hour,
  20 checks or completions / 15 min) and per email (3 / hour).
- No account enumeration: an address that already signs in gets the same answer and an email saying it already has
  an account; no link and no pending row are created for it. One email address belongs to one workspace (unchanged).
- The link token is 32 random bytes in the URL fragment (never sent to the server in the URL, never in a Referer);
  only its SHA-256 is stored. It is consumed inside the creating transaction, so a retry or a second tab cannot create
  a second workspace. A rejected password does not use it up.
- No password is stored before the email is confirmed. Pending rows hold only the names and the email; the names are
  blanked when the link is used and the row is deleted a week after it expires (maintenance worker).
- If the email provider refuses the message, the pending row is removed and the person is told to try later.
- The first-run bootstrap (`npm run bootstrap:owner`) is unchanged and still only works on an empty database.
