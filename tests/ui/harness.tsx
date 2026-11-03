/**
 * Shared DOM-test harness for back-office screens: a recording fetch mock
 * routed by "METHOD /path", and a render helper that provides the operator
 * shell (outlets + permissions) and toasts. Not a test file itself.
 */
import { vi } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/react";
import { ShellProvider } from "@/lib/shellContext";
import { ToastProvider } from "@/components/ui/Toast";
import type { ShellData } from "@/lib/auth/shell";
import type { Permission } from "@/server/auth/rbac";
import { enabledFeatures, type Feature } from "@/lib/edition";
import { contextFromMemberships } from "@/server/auth/context";
import { shellPermissions } from "@/lib/auth/shellPermissions";
import { buildRoleMatrix } from "@/server/auth/grants";

export type Call = { url: string; path: string; query: URLSearchParams; method: string; body: any; headers: Record<string, string> };
export type Routes = Record<string, (c: Call) => unknown>;

export const state: { calls: Call[]; routes: Routes } = { calls: [], routes: {} };

/** Respond with an API error envelope from a route handler. */
export const fail = (status: number, code: string, message: string, details?: unknown) => ({ __status: status, error: { code, message, details } });

export function installFetch() {
  state.calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const u = new URL(url, "http://localhost");
    const c: Call = { url, path: u.pathname, query: u.searchParams, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : undefined, headers: (init.headers ?? {}) as Record<string, string> };
    state.calls.push(c);
    const h = state.routes[`${c.method} ${c.path}`];
    if (!h) return new Response(JSON.stringify({ ok: false, error: { code: "NotFoundError", message: `no mock for ${c.method} ${c.path}` } }), { status: 404 });
    const r = h(c) as { __status?: number; error?: unknown } | undefined;
    if (r && typeof r === "object" && "__status" in r) return new Response(JSON.stringify({ ok: false, error: r.error }), { status: r.__status });
    if (r instanceof Response) return r;
    return new Response(JSON.stringify({ ok: true, data: r }), { status: 200, headers: { "content-type": "application/json" } });
  }));
}

export function teardown() {
  cleanup();
  vi.unstubAllGlobals();
}

export const OUT_A = "out-a";
export const OUT_B = "out-b";
export const ME = "u1";

const SHELL_OUTLETS = [{ id: OUT_A, code: "A1", name: "Andheri", timezone: "Asia/Kolkata" }, { id: OUT_B, code: "B1", name: "Bandra", timezone: "Asia/Kolkata" }];

/**
 * A shell from a hand-picked permission list, for tests about one permission's effect on a screen. `orgPermissions`
 * (what organization-level checks see: the shared catalogue, organization administration) defaults to the same list;
 * pass it explicitly to model a holder who lacks the organization-level right. Role-dependent behaviour belongs in
 * renderAsRole, which derives both lists from real roles.
 * `reenabled`: deferred features served anyway on a desktop (AHAROS_DESKTOP_FEATURES); hosted serves all.
 */
export function shell(permissions: Permission[], outletId = OUT_A, orgPermissions: Permission[] = permissions, desktop = false, reenabled: Feature[] = []): ShellData {
  return {
    user: { id: ME, name: "Asha", email: "a@x" }, roles: ["MANAGER"], desktop, permissions, orgPermissions, accessScope: "outlets", outletId,
    features: enabledFeatures(desktop ? "desktop" : "hosted", new Set(reenabled)),
    outlets: SHELL_OUTLETS,
  };
}

export const renderAs = (ui: React.ReactNode, permissions: Permission[], opts: { outletId?: string; orgPermissions?: Permission[]; desktop?: boolean; reenabled?: Feature[] } = {}) =>
  render(<ToastProvider><ShellProvider shell={shell(permissions, opts.outletId ?? OUT_A, opts.orgPermissions ?? permissions, opts.desktop, opts.reenabled)}>{ui}</ShellProvider></ToastProvider>);

/**
 * Real people (Stage A5): each persona is a set of memberships in a one- or two-outlet organization. The shell is
 * built by the same code the server runs (context.contextFromMemberships + lib/auth/shellPermissions over the real
 * rbac registry), so a screen test sees exactly what that person would: no hand-written permission table.
 */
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

/** What GET /api/staff/roles answers this persona (the real grants.buildRoleMatrix): mock that route with it. */
export const roleMatrixFor = (persona: Persona) => buildRoleMatrix(ctxFor(persona));

export function shellFor(persona: Persona, opts: { desktop?: boolean; reenabled?: Feature[] } = {}): ShellData {
  const ctx = ctxFor(persona);
  const outlets = SHELL_OUTLETS.filter((o) => ctx.outletIds.includes(o.id));
  return {
    user: { id: ME, name: "Asha", email: "a@x" }, roles: ctx.roles, outlets, outletId: OUT_A, ...shellPermissions(ctx, OUT_A), desktop: opts.desktop ?? false,
    features: enabledFeatures(opts.desktop ? "desktop" : "hosted", new Set(opts.reenabled ?? [])),
  };
}

export const renderAsRole = (ui: React.ReactNode, persona: Persona, opts: { desktop?: boolean; reenabled?: Feature[] } = {}) =>
  render(<ToastProvider><ShellProvider shell={shellFor(persona, opts)}>{ui}</ShellProvider></ToastProvider>);

export const posts = () => state.calls.filter((c) => c.method !== "GET");
export const gets = (path: string) => state.calls.filter((c) => c.method === "GET" && c.path === path);

/** jsdom drops a trailing "." while typing into type=number inputs; set such values directly. */
export const setValue = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
