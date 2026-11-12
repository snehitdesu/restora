/**
 * The public keys that may authorize a support-assisted Owner recovery
 * (server/auth/assistedRecovery.ts). Ed25519, raw 32-byte key in base64.
 *
 * Only PUBLIC keys live here. The matching private key is held by RESTORA
 * support, offline, and is never in this repository, a build or a deployment
 * (scripts/owner-recovery/keygen.mjs creates a pair; docs/password-recovery.md).
 * The list is compiled into the app on purpose: an environment variable or a
 * settings file could be changed by anyone at the restaurant's computer, which
 * would turn "authorized by support" into "authorized by whoever is there".
 *
 * Rotation: add the new key, ship a release, then remove the old key in a
 * later release. An empty list switches support-assisted recovery off.
 */
export type RecoveryPublicKey = { id: string; publicKey: string };

export const OWNER_RECOVERY_PUBLIC_KEYS: readonly RecoveryPublicKey[] = [
  // RESTORA support key, created 2026-11-12.
  { id: "aa945452", publicKey: "lf0afyS1gMC4P0VY/QZ9Flh6OaHAIr5hLceMZtNr758=" },
];
