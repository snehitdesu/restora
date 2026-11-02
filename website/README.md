# RESTORA website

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

## Publishing a release on the site

The download is offered only when **both** are true:

1. `src/site/release-manifest.json` has `"verified": true`, set by hand only after the build has passed the
   restaurant app's release checks (clean install on a fresh Windows machine, upgrade from the previous version with
   data preserved, POS → KOT → bill → payment → stock on the installed build). The rest of the manifest (version,
   files, sizes, SHA-256) is generated from the real files by the restaurant app's
   `node scripts/site/release-manifest.mjs` and copied here.
2. The files are uploaded and `RESTORA_DOWNLOAD_BASE_URL` points at them.

Until then the page says the release is being verified and shows no checksum. The current manifest (1.0.0-rc.5,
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
