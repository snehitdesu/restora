/**
 * `patchOf(schema)`: the PATCH form of a create schema. Every field becomes optional and its `.default()` is
 * dropped. zod v4 applies a field's default even when the field is optional and absent, so
 * `createSchema.partial()` would turn `{ phone }` into `{ phone, active: true, ... }` and an edit would
 * silently reset (and permission-check) fields nobody sent. Strict/strip mode of the object is kept.
 */
import { z } from "zod";

function withoutDefault(field: z.ZodType): z.ZodType {
  if (field instanceof z.ZodDefault || field instanceof z.ZodPrefault) return withoutDefault(field._zod.def.innerType as z.ZodType);
  return field;
}

export function patchOf<T extends z.ZodRawShape, C extends z.core.$ZodObjectConfig>(schema: z.ZodObject<T, C>) {
  const typed = schema.partial();
  const shape = Object.fromEntries(Object.entries(schema.shape).map(([k, f]) => [k, withoutDefault(f as z.ZodType)]));
  return schema.extend(shape).partial() as unknown as typeof typed;
}
