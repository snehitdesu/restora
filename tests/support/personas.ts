/**
 * TEST SUPPORT: the real people Stage A is about, as memberships in a one- or two-outlet organization. Their access
 * context is built by the server's own code (context.contextFromMemberships), so tests never keep a parallel
 * permission table. Shared by the UI harness (tests/ui/harness.tsx) and the node-side acceptance tests.
 */
import { contextFromMemberships } from "@/server/auth/context";

export const OUT_A = "out-a";
export const OUT_B = "out-b";
export const ME = "u1";

export const PERSONAS = {
  OWNER: { memberships: [{ role: "OWNER", outletId: null }], outlets: [OUT_A, OUT_B] },
  ADMIN: { memberships: [{ role: "ADMIN", outletId: null }], outlets: [OUT_A, OUT_B] },
  AREA_MANAGER_ORG: { memberships: [{ role: "AREA_MANAGER", outletId: null }], outlets: [OUT_A, OUT_B] },
  AREA_MANAGER_OUTLET: { memberships: [{ role: "AREA_MANAGER", outletId: OUT_A }], outlets: [OUT_A, OUT_B] },
  /** Coders' Cafe: the Manager of the only outlet (covers the whole shared catalogue). */
  MANAGER_ONE_OUTLET: { memberships: [{ role: "MANAGER", outletId: OUT_A }], outlets: [OUT_A] },
  /** The Manager of one outlet among two (no shared-catalogue edits). */
  MANAGER_MULTI_OUTLET: { memberships: [{ role: "MANAGER", outletId: OUT_A }], outlets: [OUT_A, OUT_B] },
  STORE: { memberships: [{ role: "STORE", outletId: OUT_A }], outlets: [OUT_A, OUT_B] },
  KITCHEN: { memberships: [{ role: "KITCHEN", outletId: OUT_A }], outlets: [OUT_A, OUT_B] },
  CAPTAIN: { memberships: [{ role: "CAPTAIN", outletId: OUT_A }], outlets: [OUT_A, OUT_B] },
  CASHIER: { memberships: [{ role: "CASHIER", outletId: OUT_A }], outlets: [OUT_A, OUT_B] },
  ACCOUNTANT: { memberships: [{ role: "ACCOUNTANT", outletId: OUT_A }], outlets: [OUT_A, OUT_B] },
} as const satisfies Record<string, { memberships: ReadonlyArray<{ role: string; outletId: string | null }>; outlets: readonly string[] }>;
export type Persona = keyof typeof PERSONAS;

/** The access context the server would build for a persona (the real context.contextFromMemberships). */
export function ctxFor(persona: Persona) {
  const p = PERSONAS[persona];
  return contextFromMemberships({ id: ME, organizationId: "org-1", isSuperAdmin: false }, p.memberships, p.outlets.map((id) => ({ id, active: true })));
}
