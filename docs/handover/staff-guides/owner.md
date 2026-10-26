# RESTORA at Coders' Cafe: Owner guide

Everything in the manager guide, plus the jobs only the owner can do. Keep the Owner password private: it is the only
key to restoring backups and choosing where backups go.

## Before launch (once)

- Answer every decision in `owner-decisions-coders-cafe.md` (menu, prices, GST with the accountant, discounts, staff).
- Chef signs the recipes (`menu-staging/chef-*.csv`); only signed recipes are imported.
- Set up the backup drive (`backup-and-recovery-procedure.md`, "Weekly"): RESTORA menu → Backup Settings (Owner).
- Do one restore drill on a spare PC (same document, "Recovering on another PC").
- Sign the acceptance checklist (`coders-cafe-acceptance-signoff.md`) only for tests you saw pass.

## Weekly (15 minutes)

1. Backup drive: plug in → Back Up Now → "Copied and verified" → unplug and take it away.
2. **Settings → Backups**: "Backed up" and the drive "Copied".
3. Reports: sales by day and item, payment methods, discounts given (who and how much), refunds and cancellations
   (Audit shows who did what).
4. Stock: the week's count and its variance; food cost.
5. Staff: remove accounts of anyone who left.

## Owner-only actions (each asks for your password again)

| Action | Where |
|---|---|
| Restore a backup | RESTORA menu → Restore from Backup… |
| Choose / stop the backup drive, change the backup interval | RESTORA menu → Backup Settings (Owner) |
| Restaurant and outlet settings, GSTIN | Settings → Organization / Outlets |
| Roles and staff accounts | Staff |

## Upgrading RESTORA

Only with a release that has a signed-off test record. Quit RESTORA, run the new `RESTORA-Setup-<version>.exe` over the
old one; on first start it backs up before updating the database. Never install an older version over a newer one.

## If the PC dies or is stolen

`backup-and-recovery-procedure.md` → "Recovering on another PC". You need: the RESTORA installer, the backup drive,
your Owner password.
