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

## Optional: start with the Coders' Cafe starter data

Off by default, and never public. Step 4 shows an unticked checkbox, **Start with the Coders' Cafe starter data**, only
when ALL of these hold: sign-up is open, `RESTORA_SIGNUP_STARTER_DATA=true`, the link was sent to an address listed
exactly in `RESTORA_SIGNUP_STARTER_DATA_EMAILS` (comma-separated; no domains or wildcards; the address is the one the
emailed link proved), and the build carries the real Coders' Cafe files (an Antideploy upload carries invented
stand-ins, so there it is never offered). Setting the switch alone offers it to nobody. Ticked, the workspace is created with the same data RESTORA Desktop's first-time setup
offers, through the same importer (`src/server/services/codersCafeData.ts`): 16 menu categories / 149 items (5% GST), a
recipe for every item and 43 batch recipes (chef-approved ones approved, the rest drafts), 172 materials (120
ingredients, packaging, prepared items), 3 suppliers (pending) with 11 purchase prices, the 31/10/2026 stock count (11
opening-stock lines at the first outlet) and dine-in tables T01–T10; setup is then marked complete, as on Desktop. It
is RESTORA's built-in dataset: nothing is read from any computer or local database.

The import runs as the new owner inside the transaction that creates the workspace, against the outlet created there.
If any part fails (including any opening-stock line), nothing is created, the link is not used up, and the page says
so; the owner can retry or untick the option. The hosted Menu screen still does not offer this import.

**On Antideploy the checkbox never appears.** The Antideploy upload (`deploy/antideploy/build-upload.mjs`) replaces the
real files with invented stand-ins (`SOURCE_SHA256` all zeros), and `signupStarterDataOffered` refuses any build without
the real files, whatever the variables say. No other restaurant's sign-up can be offered the data there.

**Giving it to the Coders' Cafe workspace on a hosted server: operator import.** After the café's workspace exists
(its owner signed up, or it was provisioned) and before anyone builds its menu, an operator runs, from a trusted
checkout with the real files and the PostgreSQL Prisma client generated:

```
# a local .env-style file the host's tooling wrote (never printed): DATABASE_URL, or DIRECT_DATABASE_URL
IMPORT_ORGANIZATION_ID=<the café's organization id> IMPORT_OUTLET_ID=<its outlet id> IMPORT_OWNER_EMAIL=<its owner's email>   npx tsx scripts/import-coders-cafe.ts            # preview: checks the target, writes nothing, prints counts
... npx tsx scripts/import-coders-cafe.ts --apply  # then type the organization's exact name
```

Targeting (`src/server/services/codersCafeOperatorImport.ts`): the organization id, outlet id, owner email and typed
name must all agree in the database: the outlet belongs to that organization and is active; the email is an active,
non-super-admin user of that organization with an active organization-wide OWNER membership. The shared importer then
runs with that owner's own access context (from the database), so every row carries that organization's id, the tables
and opening stock go to that outlet, and the audit rows name that owner (plus one `IMPORT` / `CodersCafeData` row for the
operator command). Its guards stay: a non-empty menu or any clashing record refuses the import before anything is
written; a rerun creates nothing. A checkout with the stand-ins is refused. The command prints ids, names and counts
only. There is no HTTP route for it.

**What is sensitive in it** (`prisma/coders-cafe/source/review.ts`, `coders_cafe_recipes.json`): 3 suppliers with legal
and trading names, GSTINs (one a proprietorship's, which embeds the proprietor's PAN), a trader's mobile number and
personal email, street addresses, and invoice / challan numbers with dates and totals (stored as each supplier's
notes); 11 invoice purchase rates and ~120 ingredient purchase prices (opening-stock rates); every recipe's quantities,
methods and the chef's review notes; and the café's stock count. Whoever receives the data sees all of it in RESTORA.

## Operator setup (one time, on the hosted server's environment)

1. Email first. Any Resend-compatible sender works; check it by sending yourself a password-reset email from
   `/forgot-password`.
   - **Antideploy:** turn on the application's built-in email (dashboard, or `POST /api/v1/email`). The platform then
     sets `RESEND_API_KEY` (its relay token, not a Resend key), `RESEND_BASE_URL` and `EMAIL_FROM` (the app's own address
     on `mail.antideploy.com`). No Resend account, domain or DNS. Do **not** set your own `RESEND_API_KEY` there (the
     platform then refuses to set up its relay). Set `PUBLIC_BASE_URL` to the site's https address.
   - **Resend directly** (e.g. Railway): `RESEND_API_KEY` (`re_…`), `RESEND_FROM` on a domain verified in Resend,
     `PUBLIC_BASE_URL`. `RESEND_FROM` wins over `EMAIL_FROM`; `RESEND_BASE_URL` (https only) points at a relay.
2. Then open sign-up: **`RESTORA_SIGNUP_ENABLED=true`** and redeploy.

Email quota: the host's allowance is shared by sign-up, password resets and security notices (Antideploy: 20 addresses
a day per app on Free, 100 on Go, 10 while the account is under 7 days old; 10 messages a minute). Sign-up stops sending
for the day after `RESTORA_SIGNUP_DAILY_EMAIL_LIMIT` messages (default 40, site-wide) so resets keep working; a refused
or over-quota send is reported as "temporarily unavailable", never as sent.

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
