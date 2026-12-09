// @vitest-environment jsdom
/** Must-do (operations): ready-made day-open and day-close checklists, added with one tap. */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChecklistsScreen } from "@/features/backoffice/staffOps";
import { STANDARD_CHECKLISTS } from "@/domain/standardChecklists";
import { installFetch, posts, renderAs, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/staff/checklists" }));
beforeEach(installFetch);
afterEach(teardown);

describe("ready-made checklists", () => {
  it("offers the lists not yet added, and adds one with its items", async () => {
    let added: string[] = [];
    state.routes = {
      "GET /api/staff/checklists": () => added.map((name, i) => ({ id: `t${i}`, name, kind: "OPENING", items: [], run: null })),
      "POST /api/staff/checklists": (c) => { added = [...added, c.body.name]; return { id: "t-new" }; },
    };
    renderAs(<ChecklistsScreen />, ["task.manage"]);
    await userEvent.click(await screen.findByRole("button", { name: "Add the day open checklist" }));
    await waitFor(() => expect(posts().find((p) => p.path === "/api/staff/checklists")?.body).toMatchObject({ name: "Day open", kind: "OPENING", items: STANDARD_CHECKLISTS[0].items }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Add the day open checklist" })).toBeNull());
    expect(screen.getByRole("button", { name: "Add the day close checklist" })).toBeInTheDocument();
  });
});
