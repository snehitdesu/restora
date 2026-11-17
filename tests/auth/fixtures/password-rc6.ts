/**
 * VERBATIM copy of src/server/auth/password.ts as released before AUTH-06 (git blob 9412405, unchanged from commit
 * 44af21f to HEAD 0e847bc, package version 1.0.0-rc.6). It is the password code of every build a rollback could return
 * to. Do not edit: tests/auth/password-rollback-compat.test.ts uses it to show what an OLDER build does with hashes the
 * current build writes (docs/security/RESTORA_AUTH06_ROLLBACK_COMPATIBILITY_2026-11-16.md).
 */
import bcrypt from "bcryptjs";

const ROUNDS = 10;

export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, ROUNDS);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}
