/** Auth constants safe to import anywhere (no Node/Next runtime deps). */
export const SESSION_COOKIE = "aharos_session";
/** Non-sensitive UI preference: the operator's selected outlet (always re-validated server-side). */
export const OUTLET_COOKIE = "aharos_outlet";
/** Request header set by middleware with the requested page path (for the post-login return path). */
export const PATH_HEADER = "x-aharos-path";

/**
 * Only same-origin relative paths are allowed as a post-login destination (no
 * open redirect). The path is resolved the way a browser would — which treats
 * "\" like "/" and drops tabs/newlines, so "/\evil.com" means "//evil.com" —
 * and rejected unless it stays on this origin. Returns the normalized path.
 */
export function safeReturnPath(next: string | null | undefined, fallback = "/dashboard"): string {
  if (!next || !next.startsWith("/")) return fallback;
  const base = "http://same-origin.invalid";
  try {
    const u = new URL(next, base);
    return u.origin === base ? `${u.pathname}${u.search}${u.hash}` : fallback;
  } catch {
    return fallback;
  }
}

/** Request header marking a background poll: it never counts as user activity for the idle timeout. */
export const BACKGROUND_HEADER = "x-aharos-background";

/**
 * Shared-terminal enrolment cookie (server/auth/staffPin.ts): an opaque token identifying an
 * enrolled counter PC / kitchen screen. httpOnly; only its SHA-256 is stored. PIN sign-in,
 * user switching and in-place approvals are only accepted from an enrolled terminal.
 */
export const TERMINAL_COOKIE = "aharos_terminal";
/** How long a terminal enrolment lasts before the Owner / Manager must enrol the device again. */
export const TERMINAL_TTL_DAYS = 365;

/** Staff PIN policy (digits only; the hash is bound to the user). */
export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 8;
/** Wrong PINs before the PIN is locked for PIN_LOCK_MINUTES, and before it is disabled until a manager resets it. */
export const PIN_LOCK_AFTER_FAILURES = 5;
export const PIN_DISABLE_AFTER_FAILURES = 10;
export const PIN_LOCK_MINUTES = 15;
/** A PIN approval (manager override at the terminal) must be used within this long, once, for one record. */
export const PIN_APPROVAL_TTL_SECONDS = 120;

/**
 * Actions a senior staff member can approve in place with their PIN at a terminal. The service
 * that performs the action consumes the approval in its own transaction and re-checks the
 * approver's authority then; a PIN approval never satisfies a password step-up (REAUTH_SCOPES).
 */
export const PIN_APPROVAL_SCOPES = {
  "order.discount": "apply a discount above the cashier's limit",
  "order.cancel_sent": "remove an item the kitchen has not started",
} as const;
export type PinApprovalScope = keyof typeof PIN_APPROVAL_SCOPES;
export const isPinApprovalScope = (v: unknown): v is PinApprovalScope => typeof v === "string" && Object.prototype.hasOwnProperty.call(PIN_APPROVAL_SCOPES, v);

/**
 * Step-up re-authentication scopes. A sensitive action requires a fresh
 * password confirmation for ITS scope; a grant for one scope never authorizes
 * another. Labels are shown in the confirmation prompt.
 */
export const REAUTH_SCOPES = {
  "payment.refund": "issue a refund",
  "order.void": "cancel an order",
  "order.void_item": "remove a kitchen-voided item from the bill",
  "finance.void": "cancel a financial document",
  "finance.reopen": "reopen a closed business day",
  "staff.manage": "change staff accounts or roles",
  "settings.manage": "change restaurant settings",
  "security.manage": "change account security settings",
  "backup.restore": "restore a backup",
  "backup.settings": "change where backups are kept",
} as const;
export type ReauthScope = keyof typeof REAUTH_SCOPES;
export const isReauthScope = (v: unknown): v is ReauthScope => typeof v === "string" && Object.prototype.hasOwnProperty.call(REAUTH_SCOPES, v);
