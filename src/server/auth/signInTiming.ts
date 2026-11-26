/**
 * Sign-in timing chosen by the Owner (Settings -> Security). Pure: no database, no I/O.
 *
 * Two different things, deliberately kept apart (the way counter systems such as Square, Toast and Lightspeed do it):
 *  - Idle sign-out (Organization.sessionIdleMinutes): a session nobody has used for this long is ended on the server
 *    (auth/session.validateSession). Afterwards an enrolled counter resumes with a staff PIN (staffPin.counterLockPath);
 *    any other browser signs in with the password.
 *  - Counter auto-lock (Organization.autoLockMinutes): an enrolled counter with no taps or keys for this long ends its
 *    session itself through the existing Lock path and shows the PIN screen. Null = never. Only enrolled counters
 *    lock; it never applies to a personal browser.
 *
 * The deployment keeps the last word: SESSION_IDLE_MAX_SECONDS (default 12 hours) caps whatever the Owner picks, so a
 * hosted install can hold a stricter policy than a restaurant asks for. Re-authentication before refunds, voids and
 * settings changes (auth/reauth.ts) is unaffected by both settings.
 */
import { z } from "zod";

/** Idle sign-out choices, in minutes: 15 minutes to a full 12-hour shift. There is no "never". */
export const IDLE_SIGN_OUT_CHOICES = [15, 30, 60, 240, 480, 720] as const;
/** Counter auto-lock choices, in minutes. Null (not listed) = never lock by itself. */
export const AUTO_LOCK_CHOICES = [2, 5, 10, 30] as const;

export const DEFAULT_IDLE_CEILING_SECONDS = 12 * 60 * 60;

type Env = Readonly<Record<string, string | undefined>>;

/** The deployment's ceiling on the Owner's idle choice (SESSION_IDLE_MAX_SECONDS, default 12 hours). */
export function idleCeilingSeconds(env: Env = process.env): number {
  const v = Number(env.SESSION_IDLE_MAX_SECONDS);
  return Number.isInteger(v) && v > 0 ? v : DEFAULT_IDLE_CEILING_SECONDS;
}

/**
 * The idle limit that applies to a session, in seconds. No choice (null) = the deployment default, exactly as before
 * this setting existed. A choice is capped by the deployment ceiling.
 */
export function effectiveIdleSeconds(orgMinutes: number | null | undefined, deploymentDefaultSeconds: number, env: Env = process.env): number {
  if (orgMinutes === null || orgMinutes === undefined) return deploymentDefaultSeconds;
  return Math.min(orgMinutes * 60, idleCeilingSeconds(env));
}

const choice = <T extends readonly number[]>(values: T, what: string) =>
  z.number().int().refine((v) => (values as readonly number[]).includes(v), { message: `${what} must be one of ${values.join(", ")} minutes` });

/** The settings form. Null clears a choice: idle back to the deployment default, auto-lock to never. */
export const signInTimingSchema = z
  .object({
    sessionIdleMinutes: choice(IDLE_SIGN_OUT_CHOICES, "Sign out after").nullable(),
    autoLockMinutes: choice(AUTO_LOCK_CHOICES, "Lock counter after").nullable(),
  })
  .strict();

export type SignInTiming = z.infer<typeof signInTimingSchema>;
