/** Restaurant sign-up texts shared by the server (server/auth/ownerSignup.ts) and the /signup pages. */
export const SIGNUP_CLOSED_MESSAGE =
  "New restaurant sign-up is not open on this RESTORA site. If you work at a restaurant that already uses RESTORA, ask its owner to add you.";
/** Placeholder contact shown on the closed sign-up page. TODO(owner): replace with RESTORA's real support address. */
export const SIGNUP_CONTACT_EMAIL = "support@restora.example";
export const SIGNUP_UNAVAILABLE_MESSAGE =
  "Sign-up is temporarily unavailable because RESTORA cannot send email right now. Nothing was created. Please try again later.";
export const SIGNUP_SENT_MESSAGE =
  "Check your inbox. If the address can be used for a new workspace, we have sent a link to continue. It works once and expires in 24 hours.";
export const SIGNUP_EMAIL_TAKEN_MESSAGE =
  "This email address already signs in to RESTORA, so a new workspace was not created. Sign in instead, or start again with a different email address.";

export type SignupLinkState = "ready" | "expired" | "used" | "invalid" | "closed";
export const SIGNUP_LINK_MESSAGES: Record<Exclude<SignupLinkState, "ready">, string> = {
  expired: "This link has expired. Start again to get a new one.",
  used: "This link was already used. Your workspace exists: sign in with the email and password you chose.",
  invalid: "This link is not valid. Use the newest link from your email, or start again.",
  closed: SIGNUP_CLOSED_MESSAGE,
};

/**
 * The optional "Coders' Cafe starter data" choice on the last sign-up step. It is RESTORA's built-in Coders' Cafe dataset
 * (services/codersCafeData.ts, the same import as RESTORA Desktop's first run), never a copy of anyone's local database.
 */
export const SIGNUP_STARTER_LABEL = "Start with the Coders' Cafe starter data";
export const SIGNUP_STARTER_HINT =
  "Optionally add the same Coders' Cafe data RESTORA Desktop's first-time setup offers: a menu of 149 items in 16 categories (5% GST); recipes for every item and 43 batch preparations (only the chef-approved ones are approved, the rest stay drafts and deduct no stock until approved); 172 ingredients, packaging and prepared items; 3 suppliers (pending your approval) with 11 purchase prices; the 31 October 2026 stock count (11 lines) as opening stock at your first outlet; and dine-in tables T01–T10. It is starter data from the Coders' Cafe, not your restaurant's data, and nothing is copied from any computer. You can review and change it in RESTORA after your workspace is created. Leave it unticked to start with an empty workspace.";
export const SIGNUP_STARTER_FAILED_MESSAGE =
  "Your workspace was not created because the Coders' Cafe starter data could not be added. Nothing was saved and your link still works. Try again, or untick the starter data to start with an empty workspace.";
export const SIGNUP_STARTER_NOT_OFFERED_MESSAGE = "The Coders' Cafe starter data is not offered on this site. Untick it to continue.";
