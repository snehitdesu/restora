# RESTORA — The Operating System for Restaurants

RESTORA runs a small restaurant or café: table QR ordering, counter POS with GST billing, kitchen tickets (KOT),
recipe-based stock, customers with consent, and an owner dashboard.

It ships as two applications from one code base:

- **Web application** — Next.js on PostgreSQL in production (SQLite in development), hosted on Antideploy.
- **Windows desktop application** — Electron with an embedded SQLite database, so the counter keeps working without internet.

Users: café and restaurant owners, managers, cashiers, kitchen staff and procurement staff.

## Status

- Live at one café (Coders' Cafe) on the hosted web application.
- Automated tests: a reduced qualification run passed (3,585 tests). The full suite and the PostgreSQL suite are not yet complete.
- Online payment into each restaurant's own Razorpay account is deployed but **switched off** (`RESTORA_LIVE_PAYMENTS` not set)
  until one real test payment and a legal review are complete.
- Multi-restaurant tenancy with PostgreSQL row-level security is intentionally deferred.
- Features that need an outside party (payment gateways, WhatsApp/SMS/e-mail, POS, accounting) are tested against mocks
  and are labelled `NOT EXTERNALLY VERIFIED` in [`docs/master-feature-audit.md`](docs/master-feature-audit.md).

## Requirements

- Node.js 22 (as used by CI and the Docker image) and npm
- Windows only for the desktop build

## Web application: run locally (SQLite, no external services)

```bash
npm ci
cp .env.example .env          # Windows: copy .env.example .env
npm run setup                 # prisma generate, create dev.db, load demo data
npm run dev                   # http://localhost:3000
```

Demo data is for development only. Never run `npm run setup`, `db:push` or `migrate reset` against a real database.

## Tests

```bash
npm run typecheck
npm test                      # SQLite suite
npm run e2e                   # browser tests (Playwright); builds the app first
```

PostgreSQL suite: `TEST_DATABASE_URL=postgresql://…/fresh_db npm run test:pg`. Details: [`TESTING.md`](TESTING.md).

## Web application: production

- PostgreSQL 16, migrations with `npm run db:pg:deploy` (never `db push`).
- One app instance behind HTTPS. See [`docs/production-infrastructure.md`](docs/production-infrastructure.md) and
  [`docs/production-runbook.md`](docs/production-runbook.md).

## Desktop application (Windows)

```bash
npm ci
npm run desktop:build         # builds the desktop bundle
npm run desktop:start         # runs it from the built output
npm run desktop:dist          # signed installer (see docs/desktop-release.md)
```

## Documentation

- Project presentation (8 slides): [`docs/RESTORA_PROJECT_PRESENTATION.pptx`](docs/RESTORA_PROJECT_PRESENTATION.pptx)
- Problem statement and field evidence: [`docs/RESTORA_PROBLEM_STATEMENT_AND_FIELD_EVIDENCE.docx`](docs/RESTORA_PROBLEM_STATEMENT_AND_FIELD_EVIDENCE.docx)
- Unbuilt features and engineering decisions: [`docs/RESTORA_UNBUILT_FEATURES_AND_ENGINEERING_DECISIONS.docx`](docs/RESTORA_UNBUILT_FEATURES_AND_ENGINEERING_DECISIONS.docx)
- Architecture: [`ARCHITECTURE.md`](ARCHITECTURE.md) · Database: [`DATABASE.md`](DATABASE.md) · Security: [`docs/security.md`](docs/security.md)
- Feature audit (source of truth): [`docs/master-feature-audit.md`](docs/master-feature-audit.md)
