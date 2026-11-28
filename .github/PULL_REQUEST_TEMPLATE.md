## What and why

(One paragraph: what changes for a restaurant, and why.)

## Checks (tick what you did; say why for anything you did not)

- [ ] Built from the live release line: `npm run release:lineage -- <live-commit>` says OK
- [ ] `npm run typecheck` is clean
- [ ] Tests for the change are added and pass; for money, orders or permissions there is a test for who is refused
- [ ] If the database changed: migration added to BOTH histories (prisma/migrations and prisma/postgres/migrations) and `npm run migration:pin` run
- [ ] `npm run migration:check` and `npm run secrets:scan` pass
- [ ] A new public (no sign-in) route is on the allow-list in tests/api/route-perimeter.test.ts, with a reason
- [ ] No personal data or secrets in logs, errors or test fixtures
- [ ] Looked at in a browser (screens) or tried on a real device (printers, tablets): say which
- [ ] Docs or playbooks updated if staff or support need to know

## Not done / follow-ups

(What this does not cover, and what to watch after release.)
