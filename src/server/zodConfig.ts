/**
 * zod v4 global settings. Imported for its side effect by respond.ts (every API route) and the test setup.
 * v4's built-in message for a missing value is "Invalid input: expected string, received undefined"; staff
 * see these next to form fields, so keep v3's plain "Required". Every other built-in message is v4's own,
 * and schema-specific messages (min/max/regex texts) are untouched.
 */
import { z } from "zod";

z.config({
  customError: (issue) => (issue.code === "invalid_type" && issue.input === undefined ? "Required" : undefined),
});
