"use client";

/**
 * Floor plan designer (roadmap G-26), for people who manage the outlet. One floor at a time, on the same grid the
 * server checks (src/domain/floorPlan.ts):
 *
 *  - drag a table to a cell (pointer: mouse, touch or pen), or select it and use the keyboard: arrow keys move it one
 *    cell, Shift + arrow keys make it wider / narrower / deeper / shallower;
 *  - the buttons beside the plan do the same for the selected table, and switch it square / round or take it off;
 *  - tables not on the plan wait in a tray; "Place" puts one in the first free spot;
 *  - an overlap or a table outside the floor is named in words and Save stays off until it is fixed.
 */
import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { api } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";
import { FormAlert, formError } from "@/components/ui/Form";
import { FLOOR_PLAN_COLS, FLOOR_PLAN_ROWS, clampRect, firstFreeSpot, planProblems, type PlanRect, type TableShape } from "@/domain/floorPlan";

export type PlanTable = { id: string; code: string; capacity: number; planX: number | null; planY: number | null; planW: number; planH: number; planShape: string };
type Draft = { x: number | null; y: number | null; w: number; h: number; shape: TableShape };

const shapeOf = (s: string): TableShape => (s === "ROUND" ? "ROUND" : "SQUARE");
const pct = (n: number, of: number) => `${(n / of) * 100}%`;

/** The grid as a backdrop: one line per cell, recessive. */
export const GRID_STYLE = {
  aspectRatio: `${FLOOR_PLAN_COLS} / ${FLOOR_PLAN_ROWS}`,
  backgroundImage: "linear-gradient(to right, rgb(var(--c-ink-200) / 0.6) 1px, transparent 1px), linear-gradient(to bottom, rgb(var(--c-ink-200) / 0.6) 1px, transparent 1px)",
  backgroundSize: `${100 / FLOOR_PLAN_COLS}% ${100 / FLOOR_PLAN_ROWS}%`,
} as const;

export function FloorPlanEditor({ outletId, floorId, floorName, tables, onCancel, onSaved }: { outletId: string; floorId: string | null; floorName: string; tables: PlanTable[]; onCancel: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState<Record<string, Draft>>(() => Object.fromEntries(tables.map((t) => [t.id, { x: t.planX, y: t.planY, w: t.planW, h: t.planH, shape: shapeOf(t.planShape) }])));
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const code = (id: string) => tables.find((t) => t.id === id)?.code ?? "?";

  const placed: PlanRect[] = useMemo(
    () => Object.entries(draft).flatMap(([id, d]) => (d.x === null || d.y === null ? [] : [{ id, label: `Table ${code(id)}`, x: d.x, y: d.y, w: d.w, h: d.h }])),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- code() reads the same tables the draft was made from
    [draft],
  );
  const problems = planProblems(placed);
  const overlapping = new Set(problems.length ? placed.filter((a) => placed.some((b) => b.id !== a.id && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)).map((r) => r.id) : []);
  const tray = tables.filter((t) => draft[t.id].x === null);
  const sel = selected ? draft[selected] : null;

  const update = (id: string, f: (d: Draft) => Draft) => setDraft((all) => ({ ...all, [id]: f(all[id]) }));
  const moveTo = (id: string, x: number, y: number) => update(id, (d) => ({ ...d, ...clampRect({ x, y, w: d.w, h: d.h }) }));
  const resize = (id: string, dw: number, dh: number) => update(id, (d) => (d.x === null || d.y === null ? d : { ...d, ...clampRect({ x: d.x, y: d.y, w: d.w + dw, h: d.h + dh }) }));
  const place = (id: string) => {
    const d = draft[id];
    const spot = firstFreeSpot(placed, d.w, d.h) ?? firstFreeSpot(placed, 1, 1);
    if (!spot) return setError("The floor is full: make room before placing another table.");
    update(id, (x) => ({ ...x, ...spot, ...(firstFreeSpot(placed, d.w, d.h) ? {} : { w: 1, h: 1 }) }));
    setSelected(id);
  };

  const cellAt = (e: { clientX: number; clientY: number }) => {
    const r = grid.current!.getBoundingClientRect();
    return { cx: Math.floor(((e.clientX - r.left) / r.width) * FLOOR_PLAN_COLS), cy: Math.floor(((e.clientY - r.top) / r.height) * FLOOR_PLAN_ROWS) };
  };
  const onPointerDown = (id: string) => (e: PointerEvent<HTMLButtonElement>) => {
    const d = draft[id];
    if (d.x === null || d.y === null || !grid.current) return;
    setSelected(id);
    const { cx, cy } = cellAt(e);
    drag.current = { id, dx: cx - d.x, dy: cy - d.y };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!drag.current || !grid.current) return;
    const { cx, cy } = cellAt(e);
    moveTo(drag.current.id, cx - drag.current.dx, cy - drag.current.dy);
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onKey = (id: string) => (e: KeyboardEvent<HTMLButtonElement>) => {
    const d = draft[id];
    if (d.x === null || d.y === null) return;
    const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const s = step[e.key];
    if (s) {
      e.preventDefault();
      setSelected(id);
      if (e.shiftKey) resize(id, s[0], s[1]);
      else moveTo(id, d.x + s[0], d.y + s[1]);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      update(id, (x) => ({ ...x, x: null, y: null }));
    }
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/master/tables/layout", { method: "POST", body: { outletId, floorId, tables: tables.map((t) => ({ id: t.id, ...draft[t.id] })) } });
      onSaved();
    } catch (e) {
      setError(formError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={`Arrange ${floorName}`} className="space-y-3">
      <p className="text-sm text-ink-700">
        Drag a table to where it stands, or select it and use the arrow keys (Shift + arrows to resize). Delete takes it off the plan.
      </p>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_15rem]">
        <div ref={grid} data-testid="floor-plan-editor" className="relative w-full touch-none overflow-hidden rounded-xl border border-ink-200 bg-paper" style={GRID_STYLE}>
          {placed.map((r) => {
            const d = draft[r.id];
            const t = tables.find((x) => x.id === r.id)!;
            return (
              <button
                key={r.id}
                type="button"
                aria-label={`Table ${t.code}, ${t.capacity} seats, column ${r.x + 1}, row ${r.y + 1}, ${r.w} by ${r.h}${overlapping.has(r.id) ? ", overlapping" : ""}`}
                aria-pressed={selected === r.id}
                data-table={t.code}
                onPointerDown={onPointerDown(r.id)}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onKeyDown={onKey(r.id)}
                onClick={() => setSelected(r.id)}
                className={`absolute flex cursor-grab select-none flex-col items-center justify-center border-2 text-center outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-500 active:cursor-grabbing ${d.shape === "ROUND" ? "rounded-full" : "rounded-lg"} ${overlapping.has(r.id) ? "border-bad-500 bg-bad-50" : selected === r.id ? "border-brand-500 bg-brand-50" : "border-ink-300 bg-paper-warm"}`}
                style={{ left: pct(r.x, FLOOR_PLAN_COLS), top: pct(r.y, FLOOR_PLAN_ROWS), width: pct(r.w, FLOOR_PLAN_COLS), height: pct(r.h, FLOOR_PLAN_ROWS) }}
              >
                <span className="text-sm font-extrabold leading-4 text-ink-900">{t.code}</span>
                <span className="text-[10px] text-ink-600">{t.capacity} seats</span>
              </button>
            );
          })}
        </div>
        <div className="space-y-3">
          {sel && selected && sel.x !== null ? (
            <div className="rounded-lg border border-ink-200 p-3">
              <p className="text-sm font-semibold text-ink-900">Table {code(selected)}</p>
              <p className="text-xs text-ink-600">Column {sel.x + 1}, row {(sel.y ?? 0) + 1} · {sel.w} × {sel.h} cells</p>
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                <Button size="sm" onClick={() => resize(selected, 1, 0)}>Wider</Button>
                <Button size="sm" onClick={() => resize(selected, -1, 0)}>Narrower</Button>
                <Button size="sm" onClick={() => resize(selected, 0, 1)}>Deeper</Button>
                <Button size="sm" onClick={() => resize(selected, 0, -1)}>Shallower</Button>
                <Button size="sm" onClick={() => update(selected, (d) => ({ ...d, shape: d.shape === "ROUND" ? "SQUARE" : "ROUND" }))}>{sel.shape === "ROUND" ? "Make square" : "Make round"}</Button>
                <Button size="sm" variant="ghost" onClick={() => update(selected, (d) => ({ ...d, x: null, y: null }))}>Take off plan</Button>
              </div>
            </div>
          ) : (
            <p className="text-xs text-ink-500">Select a table to resize it, change its shape or take it off the plan.</p>
          )}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-600">Not on the plan</h3>
            {tray.length === 0 ? (
              <p className="mt-1 text-xs text-ink-500">Every table on this floor is placed.</p>
            ) : (
              <ul className="mt-1 space-y-1">
                {tray.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-2 text-sm">
                    <span>Table {t.code} <span className="text-xs text-ink-500">· {t.capacity} seats</span></span>
                    <Button size="sm" onClick={() => place(t.id)} aria-label={`Place table ${t.code}`}>Place</Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
      {problems.length > 0 && (
        <ul role="alert" className="list-disc rounded-lg border border-bad-200 bg-bad-50 py-2 pl-7 pr-3 text-sm text-bad-700">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
      <FormAlert message={error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel} disabled={busy}>Cancel</Button>
        <Button variant="primary" onClick={() => void save()} loading={busy} disabled={problems.length > 0}>Save plan</Button>
      </div>
    </section>
  );
}
