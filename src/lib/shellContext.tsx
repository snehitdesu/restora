"use client";

/**
 * Client view of the operator shell: selected outlet, accessible outlets and the
 * permissions held there. Used ONLY to hide actions the user cannot perform —
 * every API call is still authorized server-side.
 */
import { createContext, useContext, useMemo } from "react";
import type { ShellData, ShellOutlet } from "@/lib/auth/shell";
import type { Permission } from "@/server/auth/rbac";
import type { Feature } from "@/lib/edition";

export type ShellCtx = {
  user: ShellData["user"];
  outlets: ShellOutlet[];
  outletId: string | null;
  outlet: ShellOutlet | null;
  /** Display only ("Organization (all)" vs "All my outlets"); never decide an action with it (Stage A5). */
  accessScope: ShellData["accessScope"];
  desktop: boolean;
  /** Held at the selected outlet: outlet-level actions (orders, outlet price, roster, stock at this outlet...). */
  can: (p: Permission) => boolean;
  /**
   * Held for an organization-level action (no outlet named), exactly as the services check it: editing the shared
   * catalogue (materials, units, suppliers, recipes) needs an organization-wide role or the permission at every active
   * outlet; organization administration needs an organization-wide role.
   */
  canOrg: (p: Permission) => boolean;
  /** Served by this edition (lib/edition.ts)? Hides deferred features; the API re-checks. */
  feature: (f: Feature) => boolean;
};

const Ctx = createContext<ShellCtx | null>(null);

export function ShellProvider({ shell, children }: { shell: ShellData; children: React.ReactNode }) {
  const value = useMemo<ShellCtx>(() => {
    const perms = new Set<string>(shell.permissions);
    const orgPerms = new Set<string>(shell.orgPermissions);
    const features = new Set<Feature>(shell.features);
    return {
      user: shell.user,
      outlets: shell.outlets,
      outletId: shell.outletId,
      outlet: shell.outlets.find((o) => o.id === shell.outletId) ?? null,
      accessScope: shell.accessScope,
      desktop: shell.desktop,
      can: (p) => perms.has(p),
      canOrg: (p) => orgPerms.has(p),
      feature: (f) => features.has(f),
    };
  }, [shell]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useShell(): ShellCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useShell must be used inside <ShellProvider>");
  return v;
}

/** The selected outlet id; back-office screens render only when one exists (see AppShell). */
export function useOutletId(): string {
  const { outletId } = useShell();
  if (!outletId) throw new Error("No outlet selected");
  return outletId;
}
