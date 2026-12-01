# Hardware and security checklists (draft)

Status: DRAFT 2026-11-28.

## Hardware install acceptance (use at every install; see also HARDWARE_ACCEPTANCE_CHECKLIST.md)
- [ ] Printer model written down: ______ paper width: ______ connection: USB / network / Windows driver
- [ ] Test bill prints, cut works, characters (rupee sign) correct
- [ ] Cash drawer kicks (if fitted)
- [ ] Kitchen ticket prints at the right station printer
- [ ] Kitchen screen (if used) shows the ticket within 3 seconds
- [ ] Counter computer on a UPS; auto-update and antivirus will not block RESTORA
- [ ] Wi-Fi tested at the farthest table with the captain device
- [ ] OFFLINE DRILL: switch Wi-Fi off for 5 minutes; the counter still takes and bills an order; turn on and confirm it syncs
- [ ] Spare paper roll and cable left on site; support contact card placed

## Certified hardware list (to fill after testing; only list what you tested)
| Item | Model | Tested date | Notes |
|---|---|---|---|
| Receipt printer | | | |
| Kitchen printer | | | |
| Cash drawer | | | |
| Tablet for captain | | | |
| Kitchen screen | | | |
| Router | | | |

## Security checklist (owner of this list: security engineer or adviser)
- [ ] Second-factor sign-in for owners and managers (NOT built yet)
- [ ] Penetration test done by an independent party, findings fixed
- [ ] Secret scanning: `npm run secrets:scan` exists and passes locally; add it to the CI workflow so it runs on every change (not yet done)
- [ ] No personal data in logs or error texts (spot check monthly)
- [ ] Support access to a restaurant's data needs the owner's consent and is audited
- [ ] Tenant isolation tests pass on PostgreSQL
- [ ] Incident response runbook rehearsed once (docs/incident-response.md)
- [ ] Bot protection on guest booking if abuse starts (phone verification code)
- [ ] Vendor review: payment gateway, messaging, e-mail, hosting
- [ ] Public contact for reporting a security problem
