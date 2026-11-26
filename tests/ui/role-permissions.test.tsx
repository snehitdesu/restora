// @vitest-environment jsdom
/**
 * Roles & permissions screen (Owner, 2026-11-25) against recorded API responses: the role's current permissions,
 * what was added or removed, permissions that cannot be given, saving exactly the ticked set, reset, and the
 * unsaved-changes guard when switching roles.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RolePermissionsScreen } from "@/features/backoffice/rolePermissions";
import { state, installFetch, teardown, renderAs, posts } from "./harness";

beforeEach(installFetch);
afterEach(teardown);

const info = (permission: string, label: string, extra: Record<string, unknown> = {}) => ({ permission, label, scope: "outlet", sensitive: false, ownerOnly: false, condition: null, ...extra });
const view = (cashier: { effective: string[]; added?: string[]; removed?: string[] }) => ({
  permissions: [
    info("order.create", "Take orders"), info("order.discount", "Give discounts"), info("reports.view", "See reports", { sensitive: true }),
    info("customer.export", "Download the customer list", { ownerOnly: true, scope: "org-admin" }),
  ],
  roles: [
    { role: "MANAGER", defaults: ["order.create", "order.discount", "reports.view"], effective: ["order.create", "order.discount", "reports.view"], added: [], removed: [], blocked: { "customer.export": "Only the Owner can have this" } },
    { role: "CASHIER", defaults: ["order.create", "order.discount"], effective: cashier.effective, added: cashier.added ?? [], removed: cashier.removed ?? [], blocked: { "customer.export": "Only the Owner can have this" } },
  ],
});

describe("roles & permissions", () => {
  it("ticks what the role has, saves exactly the ticked set, shows what changed, resets to default", async () => {
    let cashier: { effective: string[]; added?: string[]; removed?: string[] } = { effective: ["order.create", "order.discount"] };
    state.routes = {
      "GET /api/staff/roles/permissions": () => view(cashier),
      "POST /api/staff/roles/CASHIER/permissions": (c) => { cashier = { effective: c.body.permissions, added: ["reports.view"], removed: ["order.discount"] }; return { role: "CASHIER" }; },
      "POST /api/staff/roles/CASHIER/reset": () => { cashier = { effective: ["order.create", "order.discount"] }; return { role: "CASHIER" }; },
    };
    renderAs(<RolePermissionsScreen />, ["org.manage"]);
    await userEvent.click(await screen.findByRole("tab", { name: "Cashier" }));
    expect(screen.getByRole("checkbox", { name: /Take orders/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /See reports/ })).not.toBeChecked();
    // Owner-only: shown with the reason, cannot be ticked.
    expect(screen.getByRole("checkbox", { name: /Download the customer list/ })).toBeDisabled();
    expect(screen.getByText("Only the Owner can have this")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save changes" });
    expect(save).toBeDisabled();

    await userEvent.click(screen.getByRole("checkbox", { name: /Give discounts/ }));
    await userEvent.click(screen.getByRole("checkbox", { name: /See reports/ }));
    expect(screen.getByText("Removed")).toBeInTheDocument();
    expect(screen.getByText("Added")).toBeInTheDocument();
    await userEvent.click(save);
    await waitFor(() => expect(posts().find((p) => p.path === "/api/staff/roles/CASHIER/permissions")?.body).toEqual({ permissions: ["order.create", "reports.view"] }));
    expect(await screen.findByText(/1 added and 1 removed/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    const dlg = await screen.findByRole("dialog", { name: /Reset Cashier/ });
    await userEvent.click(within(dlg).getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(posts().some((p) => p.path === "/api/staff/roles/CASHIER/reset")).toBe(true));
    expect(await screen.findByText(/RESTORA's default for this role/)).toBeInTheDocument();
  });

  it("switching roles with unsaved changes asks first", async () => {
    state.routes = { "GET /api/staff/roles/permissions": () => view({ effective: ["order.create", "order.discount"] }) };
    renderAs(<RolePermissionsScreen />, ["org.manage"]);
    await userEvent.click(await screen.findByRole("tab", { name: "Cashier" }));
    await userEvent.click(screen.getByRole("checkbox", { name: /See reports/ }));
    await userEvent.click(screen.getByRole("tab", { name: "Manager" }));
    const dlg = await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
    await userEvent.click(within(dlg).getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("checkbox", { name: /See reports/ })).toBeChecked();
    await userEvent.click(screen.getByRole("tab", { name: "Manager" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Discard unsaved changes?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "Manager" })).toHaveAttribute("aria-selected", "true"));
    expect(posts()).toEqual([]);
  });
});
