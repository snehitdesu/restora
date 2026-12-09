// @vitest-environment jsdom
/**
 * Roadmap G-26 on screen: placed tables stand where they were put (left / top / size from their cells) with their live
 * colour and label, unplaced ones are named; the designer moves and resizes with the keyboard, names an overlap and
 * keeps Save off until it is fixed, places a table from the tray, and saves the whole floor.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within, waitFor, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TablesScreen, type TableRow } from "@/features/backoffice/tables";
import { FloorPlanEditor, type PlanTable } from "@/features/backoffice/floorPlanEditor";
import { state, installFetch, teardown, renderAs, OUT_A } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/tables" }));
beforeEach(installFetch);
afterEach(teardown);

const table = (code: string, over: Partial<TableRow> = {}): TableRow => ({ id: `t-${code}`, outletId: OUT_A, floorId: "f1", code, capacity: 4, status: "AVAILABLE", qrToken: null, floor: { name: "Ground" }, planX: null, planY: null, planW: 2, planH: 2, planShape: "SQUARE", ...over });

describe("the plan on the tables screen", () => {
  it("places tables where they stand; unplaced ones are named; managers can arrange", async () => {
    state.routes = {
      "GET /api/master/tables": () => [table("T1", { planX: 6, planY: 4, status: "OCCUPIED" }), table("T2", { planX: 12, planY: 8, planW: 3, planShape: "ROUND" }), table("T3")],
      "GET /api/master/floors": () => [{ id: "f1", outletId: OUT_A, name: "Ground", sortOrder: 0, tableCount: 3 }],
      "GET /api/master/outlets/out-a/common-qr": () => ({ outletId: OUT_A, qrToken: null, guestUrl: null }),
    };
    renderAs(<TablesScreen />, ["outlet.manage", "master.view"]);
    const plan = await screen.findByTestId("floor-plan");
    const t1 = within(plan).getByRole("button", { name: /^Table T1, Occupied/ });
    expect(t1).toHaveStyle({ left: "25%", top: "25%", width: `${(2 / 24) * 100}%`, height: "12.5%" });
    const t2 = within(plan).getByRole("button", { name: /^Table T2, Available/ });
    expect(t2).toHaveStyle({ left: "50%", top: "50%", width: "12.5%" });
    expect(t2.className).toContain("rounded-full");
    expect(within(plan).queryByRole("button", { name: /T3/ })).toBeNull();
    expect(screen.getByText(/Not on the plan yet: T3/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Arrange tables" })).toBeInTheDocument();
  });
});

describe("the designer", () => {
  const tables: PlanTable[] = [
    { id: "a", code: "T1", capacity: 4, planX: 0, planY: 0, planW: 2, planH: 2, planShape: "SQUARE" },
    { id: "b", code: "T2", capacity: 2, planX: 3, planY: 0, planW: 2, planH: 2, planShape: "SQUARE" },
    { id: "c", code: "T3", capacity: 6, planX: null, planY: null, planW: 2, planH: 2, planShape: "SQUARE" },
  ];

  it("moves and resizes with the keyboard, names an overlap, places from the tray and saves the floor", async () => {
    const onSaved = vi.fn();
    state.routes = { "POST /api/master/tables/layout": () => ({ saved: 3 }) };
    render(<FloorPlanEditor outletId={OUT_A} floorId="f1" floorName="Ground" tables={tables} onCancel={() => undefined} onSaved={onSaved} />);
    const save = screen.getByRole("button", { name: "Save plan" });
    const t1 = screen.getByRole("button", { name: /^Table T1, 4 seats, column 1, row 1, 2 by 2$/ });
    t1.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("button", { name: /^Table T1, 4 seats, column 1, row 2, 2 by 2$/ })).toBeInTheDocument();
    await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowRight}{/Shift}");
    // Now 4 wide from column 1: it runs into T2 at column 4.
    expect(screen.getByRole("alert")).toHaveTextContent("Table T1 and Table T2 overlap");
    expect(save).toBeDisabled();
    await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(save).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Place table T3" }));
    expect(screen.getByRole("button", { name: /^Table T3, 6 seats, column 6, row 1, 2 by 2$/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Make round" }));
    await userEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const post = state.calls.find((c) => c.method === "POST" && c.path === "/api/master/tables/layout")!;
    expect(post.body).toEqual({
      outletId: OUT_A, floorId: "f1",
      tables: [
        { id: "a", x: 0, y: 1, w: 3, h: 2, shape: "SQUARE" },
        { id: "b", x: 3, y: 0, w: 2, h: 2, shape: "SQUARE" },
        { id: "c", x: 5, y: 0, w: 2, h: 2, shape: "ROUND" },
      ],
    });
  });

  it("Delete takes a table off the plan into the tray", async () => {
    render(<FloorPlanEditor outletId={OUT_A} floorId={null} floorName="No floor" tables={tables} onCancel={() => undefined} onSaved={() => undefined} />);
    screen.getByRole("button", { name: /^Table T2,/ }).focus();
    await userEvent.keyboard("{Delete}");
    expect(screen.getByRole("button", { name: "Place table T2" })).toBeInTheDocument();
  });
});
