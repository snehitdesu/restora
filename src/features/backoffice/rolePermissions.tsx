"use client";

/**
 * Roles & permissions (Owner request 2026-11-25): the Owner chooses what each staff role may do in their restaurant.
 * Starts from RESTORA's default for the role; changes are saved as the difference (server/auth/roleOverrides.ts), with
 * the password re-entered. Owner-only permissions and organization-administration permissions for outlet roles are
 * shown but cannot be ticked; the server refuses them too.
 */
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api/client";
import { useAction, useQuery } from "@/lib/hooks/useApi";
import { useQueryState } from "@/lib/hooks/useQueryState";
import { humanize } from "@/lib/format";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Card, PageHeader, Tabs } from "@/components/ui/Page";
import { ErrorState, LoadingState } from "@/components/ui/States";

type PermissionInfo = { permission: string; label: string; scope: string; sensitive: boolean; ownerOnly: boolean; condition: string | null };
type RoleView = { role: string; defaults: string[]; effective: string[]; added: string[]; removed: string[]; blocked: Record<string, string> };
type View = { permissions: PermissionInfo[]; roles: RoleView[] };

/** Areas the permissions are grouped into, by their prefix. */
const AREAS: Array<{ title: string; prefixes: string[] }> = [
  { title: "Orders, billing and kitchen", prefixes: ["order", "payment", "kot", "menu"] },
  { title: "Guests and growth", prefixes: ["customer", "loyalty", "growth", "reservation"] },
  { title: "Stock, purchasing and recipes", prefixes: ["inventory", "master", "vendor", "purchase", "indent", "grn", "bill", "recipe"] },
  { title: "Money and reports", prefixes: ["finance", "expense", "reports", "dashboard", "anomaly", "export", "audit"] },
  { title: "Staff, outlets and settings", prefixes: ["org", "outlet", "settings", "staff", "role", "task", "integration"] },
];
const areaOf = (p: string) => AREAS.findIndex((a) => a.prefixes.includes(p.split(".")[0]));

export function RolePermissionsScreen() {
  const view = useQuery<View>("/api/staff/roles/permissions");
  const act = useAction();
  const [role, setRole] = useQueryState<string>("role", "MANAGER", ["ADMIN", "AREA_MANAGER", "MANAGER", "STORE", "KITCHEN", "CAPTAIN", "CASHIER", "ACCOUNTANT"]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [confirmReset, setConfirmReset] = useState(false);
  /** A role tab chosen while this role has unsaved changes: asked about first. */
  const [pendingRole, setPendingRole] = useState<string | null>(null);
  const current = view.data?.roles.find((r) => r.role === role);
  useEffect(() => { if (current) setChosen(new Set(current.effective)); }, [current]);

  const groups = useMemo(() => {
    const out = AREAS.map((a) => ({ title: a.title, items: [] as PermissionInfo[] }));
    const other = { title: "Other", items: [] as PermissionInfo[] };
    for (const p of view.data?.permissions ?? []) (out[areaOf(p.permission)] ?? other).items.push(p);
    return [...out, other].filter((g) => g.items.length);
  }, [view.data]);

  if (view.loading && !view.data) return <LoadingState />;
  if (view.error && !view.data) return <ErrorState error={view.error} onRetry={view.reload} />;
  if (!view.data || !current) return null;

  const defaults = new Set(current.defaults);
  const saved = new Set(current.effective);
  const dirty = chosen.size !== saved.size || [...chosen].some((p) => !saved.has(p));
  const toggle = (p: string, on: boolean) => setChosen((s) => { const n = new Set(s); if (on) n.add(p); else n.delete(p); return n; });
  const save = () => act.run(async () => { await api(`/api/staff/roles/${role}/permissions`, { method: "POST", body: { permissions: [...chosen] } }); view.reload(); }, { success: `${humanize(role)} permissions saved` });
  const reset = () => act.run(async () => { await api(`/api/staff/roles/${role}/reset`, { method: "POST", body: {} }); setConfirmReset(false); view.reload(); }, { success: `${humanize(role)} is back to RESTORA's default` });
  const changed = current.added.length + current.removed.length;

  return (
    <>
      <PageHeader title="Roles & permissions" subtitle="Choose what each staff role can do in your restaurant. The Owner always has everything." />
      <Tabs label="Role" value={role} onChange={(r) => (dirty ? setPendingRole(r) : setRole(r))}
        options={view.data.roles.map((r) => ({ value: r.role, label: `${humanize(r.role)}${r.added.length + r.removed.length ? " •" : ""}` }))} />
      <Card title={humanize(role)} className="mb-4"
        actions={<div className="flex gap-2">
          {changed > 0 && <Button size="sm" variant="ghost" onClick={() => setConfirmReset(true)}>Reset to default</Button>}
          <Button size="sm" variant="primary" disabled={!dirty} loading={act.busy} onClick={() => void save()}>Save changes</Button>
        </div>}>
        <p className="mb-3 text-sm text-ink-600" role="status">
          {changed ? `${current.added.length} added and ${current.removed.length} removed compared with RESTORA's default.` : "RESTORA's default for this role."}
          {" "}Changes apply to everyone with this role at their next action, and saving asks for your password.
        </p>
        <div className="space-y-4">
          {groups.map((g) => (
            <fieldset key={g.title}>
              <legend className="eyebrow mb-1">{g.title}</legend>
              <ul className="divide-y divide-ink-100 rounded-md border border-ink-200">
                {g.items.map((p) => {
                  const on = chosen.has(p.permission);
                  const blocked = !defaults.has(p.permission) ? current.blocked[p.permission] : undefined;
                  const id = `perm-${p.permission}`;
                  return (
                    <li key={p.permission} className="flex items-start gap-2 px-3 py-2">
                      <input id={id} type="checkbox" className="mt-1" checked={on} disabled={Boolean(blocked) && !on} onChange={(e) => toggle(p.permission, e.target.checked)} />
                      <label htmlFor={id} className="min-w-0 flex-1 text-sm">
                        <span className="text-ink-900">{p.label}</span>
                        <span className="ml-2 inline-flex flex-wrap gap-1 align-middle">
                          {defaults.has(p.permission) && !on && <Badge tone="bad">Removed</Badge>}
                          {!defaults.has(p.permission) && on && <Badge tone="ok">Added</Badge>}
                          {p.sensitive && <Badge tone="warn">Sensitive</Badge>}
                        </span>
                        {blocked && <span className="block text-xs text-ink-500">{blocked}</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </fieldset>
          ))}
        </div>
      </Card>
      {pendingRole && (
        <Dialog open onClose={() => setPendingRole(null)} title="Discard unsaved changes?" size="sm"
          footer={<><Button onClick={() => setPendingRole(null)}>Keep editing</Button><Button variant="danger" onClick={() => { setRole(pendingRole); setPendingRole(null); }}>Discard</Button></>}>
          <p className="text-sm text-ink-700">Your changes to {humanize(role)} are not saved yet.</p>
        </Dialog>
      )}
      {confirmReset && (
        <Dialog open onClose={() => setConfirmReset(false)} title={`Reset ${humanize(role)} to RESTORA's default?`} size="sm"
          footer={<><Button onClick={() => setConfirmReset(false)}>Keep my changes</Button><Button variant="primary" loading={act.busy} onClick={() => void reset()}>Reset</Button></>}>
          <p className="text-sm text-ink-700">Your {changed} change{changed === 1 ? "" : "s"} to this role are removed.</p>
        </Dialog>
      )}
    </>
  );
}
