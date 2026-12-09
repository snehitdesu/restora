/**
 * Floor plan rules (roadmap G-26), shared by the designer and the server: every floor is a grid of FLOOR_PLAN_COLS ×
 * FLOOR_PLAN_ROWS cells; a placed table covers w × h cells from its top-left cell (x, y), stays inside the grid and never
 * overlaps another table on the same floor. A table with no cell is "not on the plan yet".
 */
export const FLOOR_PLAN_COLS = 24;
export const FLOOR_PLAN_ROWS = 16;
export const TABLE_SIZE_MIN = 1;
export const TABLE_SIZE_MAX = 6;
export const TABLE_SHAPES = ["SQUARE", "ROUND"] as const;
export type TableShape = (typeof TABLE_SHAPES)[number];

export type PlanRect = { id: string; label: string; x: number; y: number; w: number; h: number };

const overlap = (a: PlanRect, b: PlanRect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** What is wrong with a set of placed tables on one floor, in words; empty when the plan can be saved. */
export function planProblems(rects: PlanRect[]): string[] {
  const out: string[] = [];
  for (const r of rects) {
    if (![r.x, r.y, r.w, r.h].every(Number.isInteger)) out.push(`${r.label}: position and size are whole cells`);
    else if (r.w < TABLE_SIZE_MIN || r.h < TABLE_SIZE_MIN || r.w > TABLE_SIZE_MAX || r.h > TABLE_SIZE_MAX) out.push(`${r.label}: a table is ${TABLE_SIZE_MIN} to ${TABLE_SIZE_MAX} cells wide and deep`);
    else if (r.x < 0 || r.y < 0 || r.x + r.w > FLOOR_PLAN_COLS || r.y + r.h > FLOOR_PLAN_ROWS) out.push(`${r.label} is outside the floor`);
  }
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) if (overlap(rects[i], rects[j])) out.push(`${rects[i].label} and ${rects[j].label} overlap`);
  return out;
}

/** The first free top-left cell (row by row) where a w × h table fits beside the placed ones; null when the floor is full. */
export function firstFreeSpot(placed: PlanRect[], w: number, h: number): { x: number; y: number } | null {
  for (let y = 0; y + h <= FLOOR_PLAN_ROWS; y++) {
    for (let x = 0; x + w <= FLOOR_PLAN_COLS; x++) {
      const probe = { id: "", label: "", x, y, w, h };
      if (!placed.some((p) => overlap(p, probe))) return { x, y };
    }
  }
  return null;
}

/** Keep a table inside the grid after a move or resize. */
export function clampRect<T extends { x: number; y: number; w: number; h: number }>(r: T): T {
  const w = Math.min(TABLE_SIZE_MAX, Math.max(TABLE_SIZE_MIN, Math.round(r.w)));
  const h = Math.min(TABLE_SIZE_MAX, Math.max(TABLE_SIZE_MIN, Math.round(r.h)));
  return { ...r, w, h, x: Math.min(FLOOR_PLAN_COLS - w, Math.max(0, Math.round(r.x))), y: Math.min(FLOOR_PLAN_ROWS - h, Math.max(0, Math.round(r.y))) };
}
