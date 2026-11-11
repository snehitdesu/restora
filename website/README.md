# RESTORA website

> **Superseded for deployment (2026-11-11).** The live site is served by the restaurant app itself
> (`src/site`, `src/app/(site)`, byte-identical copies of the files here when this note was written), deployed as one
> server on Antideploy: see `deploy/antideploy/README.md` in the repository root. Change the site there; edits made
> only in this folder never reach the live site. This folder is kept as the source of the earlier website-only
> deployment.

The public marketing website for RESTORA Desktop. It is its own Next.js app with its own `package.json`,
lockfile, Tailwind setup and tests, and is deployed on its own.

It has **no dependency on the restaurant app**: no database, no Prisma, no RESTORA API, no session, and it never
needs RESTORA Desktop to be running. `tests/website.test.ts` enforces that (imports, dependencies, no `/api/` use).
The restaurant app (repository root) excludes this folder from its typecheck, lint and build.

## Commands

```bash
cd website
npm ci
npm run dev          # http://localhost:3200
npm start            # production server (after `npm run build`): listens on $PORT, or 3000 when PORT is unset
npm run typecheck
npm run lint
npm test             # unit guards (vitest)
npm run build
npm run e2e          # Playwright against the production build (run `npm run build` first)
```

## Configuration

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_SITE_URL` | Canonical origin for metadata, Open Graph and the sitemap. Build-time. Defaults to `http://localhost:3000` (never presented as a real domain). |
| `RESTORA_DOWNLOAD_BASE_URL` | Folder URL where release files are hosted. HTTPS only (HTTP only for localhost), no credentials. Read per request. Unset = "not published". |
| `RESTORA_LOCAL_ARTIFACT_DIR` | `next dev` only: a local folder holding the built installer, streamed by `/download/<target>` to test the flow. Ignored by production builds. |
| `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `BUCKET_NAME` | A **private** S3-compatible release bucket (set by the hosting platform for an attached bucket). Server-side only, read per request, used only when `RESTORA_DOWNLOAD_BASE_URL` is unset. `/download/<target>` then redirects to a signed link to `releases/<version>/<file>`, valid for 10 minutes, never cached. The keys never reach the browser or the repository. |

## Publishing a release on the site

The download is offered only when **both** are true:

1. `src/site/release-manifest.json` has `"verified": true`, set by hand only after the build has passed the
   restaurant app's release checks (clean install on a fresh Windows machine, upgrade from the previous version with
   data preserved, POS → KOT → bill → payment → stock on the installed build). The rest of the manifest (version,
   files, sizes, SHA-256) is generated from the real files by the restaurant app's
   `node scripts/site/release-manifest.mjs` and copied here.
2. The files are uploaded and `RESTORA_DOWNLOAD_BASE_URL` points at them.

An unverified build can be offered **only** by the owner's decision, recorded in the manifest's `unverifiedTestBuild`
(`offered`, the `targets` it covers and its `knownLimits`). It then stays `"verified": false`, is labelled "Unverified
test build" on every page with its known limits, its SHA-256 and the `certutil` check, and only the listed targets are
linked. Upload the exact recorded installer with `npx tsx website/scripts/upload-release.ts <installer.exe>`: it refuses
any file whose size or SHA-256 differs from the manifest, reads the bucket settings from `website/.env` (git-ignored),
never prints keys or signed links, and verifies the upload by reading it back through a signed link.

Without a verified release or an unverified-test-build decision, the page says the release is being verified and shows
no checksum. The current manifest (1.0.0-rc.5,
record `docs/desktop-release-rc5.md` in the restaurant app) is **not verified**: the clean Windows machine checklist
has not been run, and the files are not hosted.

## Content rules

`src/site/content.ts` lists only what RESTORA Desktop ships, with limits stated. Features the desktop edition defers
(guest QR ordering, online payment gateways, cloud sync, ordering platforms, phone apps, campaigns) are not offered;
`tests/website.test.ts` fails if they reappear outside the release notes' "Not in RESTORA Desktop" list. No
testimonials, customer counts, certifications or performance figures. Privacy and Terms are drafts with bracketed
placeholders for legal review. Pricing is not published.

## Screenshots

`public/site/screens/*.webp` are real RESTORA screens with sample data, captured by the restaurant app's
`scripts/site/capture-screens.mjs` (see its `docs/website.md`) and copied here.
