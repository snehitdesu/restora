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
