# RESTORA addresses (URLs)

What each kind of address is for, so links stay stable (UX fix list 2026-11-25, batch 3).

## Guest links (short, printed or messaged; never change them)

| Address | What it opens | Where it comes from |
|---|---|---|
| `/t/<token>` | Ordering at a table (or the restaurant's common QR) | Table QR codes, restaurant QR |
| `/o/<orderId>` | A guest's order status page | After a QR order |
| `/f/<token>` | The feedback form for one visit | Feedback request, WhatsApp thank-you |
| `/u/<token>` | One-click unsubscribe for one channel | Footer of every offer |
| `/r/<code>` | A referral link | Guests sharing their code |

These are printed on paper and sent in messages that live for months: their shape must not change. A new kind of
guest link gets its own one-letter prefix.

## Staff screens

- Screen choices that are worth sharing live in the query string and are written with `useQueryState`
  (`src/lib/hooks/useQueryState.ts`): `?status=` on Campaigns, `?role=` on Roles & permissions, `?paper=` on
  Receipt templates. The default value is left out; Refresh and bookmarks keep the view; Back is not affected.
- One-shot actions in an address (`?print=1` on a bill) are removed from the address as soon as they run, so Refresh
  or a bookmark never repeats them.
- Moving or renaming a screen keeps the old address working with a redirect (next.config `redirects`).
