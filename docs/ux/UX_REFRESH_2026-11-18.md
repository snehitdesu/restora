# RESTORA UX refresh: phase 1 (2026-11-18)

Branch `feat/ux-refresh` (worktree `restora-ux`), on top of `73b6a84` (the Coders' Cafe KOT fix). Local, not pushed.
The client's exe is unaffected.

## 1. Where RESTORA stood

How this was judged:
- RESTORA's own screens, measured in Chromium at 390, 768, 1024 and 1440 px;
- the Petpooja sign-in screenshot the Owner shared;
- the ui-ux-pro-max guideline set (WCAG, touch, responsive);
- general knowledge of current restaurant POS products (Petpooja, Toast, Square, Lightspeed, Posist).

No fresh market research was done for this document.

| Area | RESTORA before | What leading POS products do | Gap |
|---|---|---|---|
| Sign-in | A centred card on beige; email + password together; no social sign-in | Split screen with a friendly illustration and welcome; "email or mobile" → Continue; Sign in with Google; a short "New? Contact us" line | High: the sign-in is the first impression |
| Phones | At 390 px **every back-office screen scrolled sideways**: the outlet selector pushed Search, Notifications and Sign out past the edge | No sideways scrolling; the top bar collapses | High |
| Touch | Menu, close, search, bell, password and sign-out buttons were 32–38 px; navigation links 36 px | ≥ 44 × 44 px on touch screens | High (counter staff use tablets) |
| Dashboard on a phone | Action buttons wrapped mid-label ("Open / POS"); the headline figure overflowed its card | Whole buttons wrap; the key figure gets the full width | Medium |
| Brand | A warm, distinctive palette (terracotta, saffron, espresso) | Most competitors use generic blue or red | **A strength: kept.** The design database suggested "trust blue + glassmorphism"; that was rejected because it would make RESTORA look like everyone else |

## 2. What changed (phase 1)

| Change | Files |
|---|---|
| **Split-screen sign-in** with RESTORA's own SVG illustration (billing tablet, the "3(X)" KOT, a cup of chai), "Welcome!", three product chips; a white card. Phones show the brand and the card only. Used by every auth page | `src/components/layout/AuthShell.tsx`, `AuthIllustration.tsx` |
| **Two-step sign-in**: "Email address or mobile number" → Continue → Password (with "Change"). Step 1 makes no server call, so it cannot reveal accounts. Password managers keep working, including autofill on step 1. "Forgot password?" appears on both steps | `src/app/login/LoginForm.tsx`, `page.tsx` |
| **Sign in with a mobile number**: matches the number saved on the staff profile (last 10 digits, any formatting). A number shared by two people, or unknown, fails exactly like a wrong password | `src/server/auth/login.ts` |
| **Sign in with Google** (existing active users only; no sign-up). OIDC code flow with PKCE, state and nonce; the ID token is verified with `jose` (already a dependency: **no new package**). Opens an ordinary RESTORA session (hashed token, idle timeout, audit `LOGIN {method: GOOGLE}`), and is rate limited. **Off until configured; always off in RESTORA Desktop** (Google blocks sign-in inside app windows, and the desktop must work offline) | `src/server/auth/google.ts`, `src/app/api/auth/google/{start,callback}`, `.env.example` |
| **No sideways scrolling on phones**: the outlet selector shrinks and truncates; the header's right-hand cluster never overflows | `AppShell.tsx`, `OutletSwitcher.tsx` |
| **44 px touch targets** on phones and tablets (desktop keeps the compact sizes): menu, close, search, bell, password, sign out, navigation links, outlet selector | `AppShell.tsx`, `SearchPalette.tsx`, `LogoutButton.tsx`, `SideNav.tsx`, `OutletSwitcher.tsx` |
| **Phone menu drawer**: Escape closes it; no background scroll; announced as a dialog; up to 85 % width | `AppShell.tsx` |
| **Dashboard on phones**: actions wrap as whole buttons; "Net sales" spans the row; figures scale down on small screens | `src/app/(app)/dashboard/page.tsx` |

Measured at 390 px, before → after:

| Screen | Sideways scroll | Buttons under 44 px |
|---|---|---|
| Dashboard | yes → **no** | 86 → **4** |
| POS | yes → **no** | 2 → **1** |
| Kitchen | yes → **no** | 4 → **3** |
| Menu | yes → **no** | 85 → **6** |

What remains under 44 px is mostly inline text links (allowed by WCAG 2.5.8) and the logo link.

## 3. Verification (2026-11-18)

- `tsc --noEmit` exit 0; eslint on the changed files exit 0; `npm run build` exit 0.
- Vitest: `tests/auth`, `tests/api` and `tests/ui/components.test.tsx`: 1,105 passed, 2 failed.
  - One failure was the route-perimeter registry, now fixed (11/11).
  - The other is `coders-cafe-menu-import` "F1 opening stock". It **fails identically on the base commit `73b6a84`**, so it is pre-existing and not caused by this work.
  - New tests: Google and mobile sign-in 8/8; login form 23/23.
- Browser (Playwright, production build): login, session, password-lifecycle, rbac, owner-recovery, multi-device and stock-movements.
  - The first run had 2 real failures: the logo rendered twice, and "Forgot password?" was hidden until step 2. Both were fixed.
  - Re-runs: 17/17 and 24/24.
- **Not run:**
  - The full browser suite.
  - The desktop (Electron) E2E. Its sign-in steps were updated but not executed, and the desktop exe was not rebuilt from this branch.
  - PostgreSQL.
- Screenshots: `C:\RESTORA-RC7-WORK\ux-shots\`.

## 4. To turn on Google sign-in (Owner, hosted website only)

1. Google Cloud Console → APIs & Services → OAuth consent screen (app name, support email) → Credentials → OAuth client ID (Web application).
2. Authorized redirect URI: `https://<your RESTORA address>/api/auth/google/callback`.
3. On the server, set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (and `PUBLIC_BASE_URL`). Never commit them.
4. Staff sign in with the Google account whose verified email equals their RESTORA email.

## 5. Next phases (proposed, not done)

1. **Contact:** a real "Contact us" address or page. None exists; the privacy page still says "[To be completed]".
2. **POS on tablets:** a bigger item grid, a sticky cart and the payment sheet within thumb reach; measure at 768 × 1024.
3. **Tables and lists on phones:** card layouts instead of wide tables (Menu, Orders, Inventory).
4. **Empty and loading states** with friendly illustrations in the same style as the sign-in.
5. **Onboarding checklist** after the first sign-in (menu, printer, staff, GST, recovery codes).
6. **Lighter page background** (less beige) and consistent 8 px spacing. Optional; it is a brand decision.
7. **OTP sign-in by mobile.** It needs an SMS provider (cost and an external account), so it is the Owner's call.
