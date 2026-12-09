"use client";

/**
 * Owner onboarding: Menu → Recipes (draft import, review, approval) → Opening stock → Staff → Finish.
 *
 * Every call goes through `api()` (the `{ ok, data }` envelope, ApiError on failure). Nothing on this
 * screen is decided client-side: imports are all-or-nothing on the server, and each step's state is
 * re-read from GET /api/setup/status after a change. Recipe approval and staff creation use the
 * existing /api/recipes and Staff screen, so their own checks (unit validation, step-up re-auth) apply.
 */
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, describeError } from "@/lib/api/client";
import { useShell } from "@/lib/shellContext";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Card, PageHeader, Tabs } from "@/components/ui/Page";
import { Field, FormAlert, Input, Textarea } from "@/components/ui/Form";
import { useToast } from "@/components/ui/Toast";

export type SetupStatus = {
  setupCompleted: boolean; menuItems: number; recipes: number; approvedRecipes: number; draftRecipes: number; openingStockLines: number; people?: number;
  /** Roadmap G-40: the path to a first bill. */
  tables?: number; printers?: number; firstBillAt?: string | null; startedAt?: string;
};

/** "12 minutes", "3 hours", "2 days": how long the first bill took after sign-up. */
export function sinceText(fromIso: string, toIso: string): string {
  const min = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60_000));
  if (min < 120) return `${min} minute${min === 1 ? "" : "s"}`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} hours`;
  return `${Math.round(h / 24)} days`;
}

/**
 * Roadmap G-40: the shortest path to a first bill, each step read from what exists. Tables and a printer are optional
 * (a takeaway counter needs no tables; a bill can be shown on screen until a printer is connected).
 */
export function FirstBillPath({ status, onMenu }: { status: SetupStatus; onMenu: () => void }) {
  const steps = [
    { key: "menu", done: status.menuItems > 0, title: "Add your menu", hint: "Import a list or start from the starter menu", action: <Button size="sm" onClick={onMenu}>Open menu step</Button> },
    { key: "tables", done: (status.tables ?? 0) > 0, title: "Add your tables", hint: "Optional for a takeaway counter", action: <Link className="text-sm font-semibold underline underline-offset-2" href="/tables">Floors & tables</Link> },
    { key: "printer", done: (status.printers ?? 0) > 0, title: "Connect a printer", hint: "Optional: bills show on screen until one is connected", action: <Link className="text-sm font-semibold underline underline-offset-2" href="/settings/printers">Printers</Link> },
    { key: "bill", done: Boolean(status.firstBillAt), title: "Take your first bill", hint: "At the counter: choose dishes, take the payment", action: <Link className="text-sm font-semibold underline underline-offset-2" href="/pos">Open POS</Link> },
  ];
  const done = steps.filter((s) => s.done).length;
  return (
    <section aria-labelledby="first-bill-h" className="rounded-xl border border-ink-200/70 bg-paper p-4 shadow-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="first-bill-h" className="text-sm font-semibold text-ink-900">Your first bill</h2>
        <p data-testid="first-bill-summary" className="text-xs text-ink-600">
          {status.firstBillAt && status.startedAt ? `First bill taken ${sinceText(status.startedAt, status.firstBillAt)} after sign-up` : `${done} of ${steps.length} done · about 10 minutes from a menu to a bill`}
        </p>
      </div>
      <ol className="mt-2 divide-y divide-ink-100">
        {steps.map((s, i) => (
          <li key={s.key} data-step={s.key} data-done={s.done ? "true" : "false"} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="flex items-start gap-2">
              <span aria-hidden className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${s.done ? "bg-ok-500 text-white" : "bg-ink-100 text-ink-700"}`}>{s.done ? "✓" : i + 1}</span>
              <span>
                <span className="block text-sm font-semibold text-ink-900">{s.title}{s.done && <span className="ml-2 text-xs font-medium text-ok-700">Done</span>}</span>
                <span className="block text-xs text-ink-600">{s.hint}</span>
              </span>
            </span>
            {!s.done && s.action}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Which of the four setup steps are done (Finish is the fifth). Staff counts once someone besides the owner is active. */
export function setupProgress(s: SetupStatus): { menu: boolean; recipes: boolean; stock: boolean; staff: boolean; done: number } {
  const steps = { menu: s.menuItems > 0, recipes: s.approvedRecipes > 0, stock: s.openingStockLines > 0, staff: (s.people ?? 0) > 1 };
  return { ...steps, done: Object.values(steps).filter(Boolean).length };
}

/** A small CSV reader for the preview (quoted fields, commas and doubled quotes inside quotes). The server checks the real import. */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

/** A chosen file's text (FileReader works in every browser, including older ones without File.text()). */
function readFileText(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ""));
    r.onerror = () => reject(r.error ?? new Error("Could not read the file"));
    r.readAsText(file);
  });
}

export const MENU_TEMPLATE_CSV = "category,itemName,price,isVeg,description,gst\nBeverages,Masala Chai,30,true,Fresh ginger tea,5\nMains,Chicken Biryani,220,false,\"Served with raita, salan\",5\n";
type RowError = { row: number; itemName?: string; ingredientName?: string; error: string };
type Step = "menu" | "recipes" | "stock" | "staff" | "finish";

/** Per-row problems carried by a 422 (details.errors / details.invalid), or none. */
export function rowErrorsOf(e: unknown): RowError[] {
  if (!(e instanceof ApiError) || !e.details || typeof e.details !== "object") return [];
  const d = e.details as { errors?: unknown; invalid?: unknown };
  const rows = Array.isArray(d.errors) ? d.errors : Array.isArray(d.invalid) ? d.invalid : [];
  return rows.filter((r): r is RowError => Boolean(r) && typeof (r as RowError).error === "string");
}

function Problems({ error, rows }: { error: string | null; rows: RowError[] }) {
  if (!error && rows.length === 0) return null;
  return (
    <div role="alert" className="space-y-1">
      <FormAlert message={error} />
      {rows.length > 0 && (
        <ul className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-bad-100 bg-bad-50 px-3 py-2 text-sm text-bad-700">
          {rows.map((r, i) => (
            <li key={i}>Row {r.row}{r.itemName || r.ingredientName ? ` (${r.itemName ?? r.ingredientName})` : ""}: {r.error}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<RowError[]>([]);
  const run = useCallback(async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(label);
    setError(null);
    setRows([]);
    try {
      return await fn();
    } catch (e) {
      setError(describeError(e));
      setRows(rowErrorsOf(e));
      return undefined;
    } finally {
      setBusy(null);
    }
  }, []);
  const clear = () => { setError(null); setRows([]); };
  return { busy, error, rows, run, clear };
}

// ---------------------------------------------------------------- menu
type MenuCheck = { summary: { total: number; valid: number; invalid: number }; invalid: RowError[]; duplicates: Array<{ itemName: string; count: number }> };

function MenuStep({ status, onChanged }: { status: SetupStatus; onChanged: () => void }) {
  const toast = useToast();
  const [csv, setCsv] = useState("");
  const [check, setCheck] = useState<MenuCheck | null>(null);
  const a = useAction();
  const hasMenu = status.menuItems > 0;

  const validate = async () => {
    const r = await a.run("check", () => api<MenuCheck>("/api/setup/menu/validate", { method: "POST", body: { csv } }));
    if (r) setCheck(r);
  };
  const importNow = async () => {
    const r = await a.run("import", () => api<{ categoriesCreated: number; categoriesReused: number; itemsCreated: number }>("/api/setup/menu/import", { method: "POST", body: { csv } }));
    if (r) {
      toast.show(`Imported ${r.itemsCreated} menu items (${r.categoriesCreated} new categories)`, "ok");
      setCheck(null);
      onChanged();
    }
  };

  return (
    <Card title="Menu">
      {hasMenu ? (
        <p className="text-sm">
          <Badge tone="ok">Done</Badge> {status.menuItems} menu items exist. The setup import only fills an empty menu; edit items on the{" "}
          <Link className="underline" href="/menu">Menu</Link> screen.
        </p>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-ink-300 bg-paper px-3 py-1.5 font-medium hover:bg-ink-50">
              Upload a CSV file
              <input type="file" accept=".csv,text/csv" className="sr-only" aria-label="Upload a menu CSV file"
                onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setCsv(await readFileText(f)); setCheck(null); a.clear(); } }} />
            </label>
            <a className="underline" download="restora-menu-template.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(MENU_TEMPLATE_CSV)}`}>Download the template</a>
            <span className="text-xs text-ink-600">From Excel: File, Save as, CSV (comma delimited).</span>
          </div>
          <Field label="Menu CSV" hint="Header row: category, itemName, price, isVeg, and optionally description, gst. Quote fields that contain commas; a trailing description may contain commas.">
            <Textarea rows={10} className="font-mono text-sm" value={csv} onChange={(e) => { setCsv(e.target.value); setCheck(null); a.clear(); }} placeholder={"category,itemName,price,isVeg,description\n…"} />
          </Field>
          <Problems error={a.error} rows={a.rows} />
          {check && (
            <div className="rounded-md border p-3 text-sm" data-testid="menu-check">
              <p>{check.summary.valid} ready, {check.summary.invalid} with problems.</p>
              <MenuPreview csv={csv} />
              {check.invalid.length > 0 && <Problems error={null} rows={check.invalid} />}
            </div>
          )}
          <div className="flex gap-2">
            <Button onClick={validate} loading={a.busy === "check"} disabled={!csv.trim() || Boolean(a.busy)}>Check</Button>
            <Button variant="primary" onClick={importNow} loading={a.busy === "import"} disabled={!check || check.summary.invalid > 0 || check.summary.valid === 0 || Boolean(a.busy)}>Import menu</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

/** The first rows as they will be read, before importing. */
function MenuPreview({ csv }: { csv: string }) {
  const rows = parseCsvRows(csv);
  if (rows.length < 2) return null;
  const [head, ...body] = rows;
  const col = (name: string) => head.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
  const cols = [["Category", col("category")], ["Item", col("itemName")], ["Price", col("price")], ["Veg", col("isVeg")]] as const;
  return (
    <table className="mt-2 w-full text-left text-xs" aria-label="Menu preview">
      <thead><tr>{cols.map(([label]) => <th key={label} className="border-b py-1 pr-2">{label}</th>)}</tr></thead>
      <tbody>{body.slice(0, 10).map((r, i) => <tr key={i}>{cols.map(([label, j]) => <td key={label} className="py-0.5 pr-2">{j >= 0 ? r[j] : ""}</td>)}</tr>)}</tbody>
      {body.length > 10 && <tfoot><tr><td colSpan={4} className="pt-1 text-ink-600">and {body.length - 10} more rows</td></tr></tfoot>}
    </table>
  );
}

// ---------------------------------------------------------------- recipes
type RecipeRow = { id: string; name: string; menuItem: { name: string } | null; versions: Array<{ id: string; version: number; status: string; estimated: boolean }> };
type RecipeCheck = { summary: { valid: number; invalid: number; duplicates: number }; invalid: RowError[] };
const RECIPE_EXAMPLE = `[
  {
    "itemName": "<menu item name>",
    "yieldQty": 1,
    "ingredients": [
      { "ingredientName": "<material name>", "qty": 100, "unit": "g" }
    ]
  }
]`;

function RecipesStep({ status, onChanged }: { status: SetupStatus; onChanged: () => void }) {
  const toast = useToast();
  const [json, setJson] = useState("");
  const [check, setCheck] = useState<RecipeCheck | null>(null);
  const [recipes, setRecipes] = useState<RecipeRow[] | null>(null);
  const a = useAction();
  const review = useAction();

  const load = useCallback(async () => {
    const r = await review.run("load", () => api<RecipeRow[]>("/api/recipes", { query: { outputType: "MENU_ITEM", take: 500 } }));
    if (r) setRecipes(r);
  }, [review.run]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);

  const parsed = (): unknown[] | null => {
    try {
      const v = JSON.parse(json);
      return Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  };
  const validate = async () => {
    const recipesIn = parsed();
    if (!recipesIn) { a.clear(); setCheck(null); await a.run("check", async () => { throw new Error("Recipes must be a JSON array (see the example)"); }); return; }
    const r = await a.run("check", () => api<RecipeCheck>("/api/setup/recipes/validate", { method: "POST", body: { recipes: recipesIn } }));
    if (r) setCheck(r);
  };
  const importNow = async () => {
    const r = await a.run("import", () => api<{ importedCount: number }>("/api/setup/recipes/import", { method: "POST", body: { recipes: parsed() } }));
    if (r) {
      toast.show(`Imported ${r.importedCount} recipe(s) as drafts`, "ok");
      setJson("");
      setCheck(null);
      onChanged();
      void load();
    }
  };
  const approve = async (versionId: string) => {
    const r = await review.run(`approve:${versionId}`, () => api(`/api/recipes/versions/${versionId}/approve`, { method: "POST" }));
    if (r) {
      toast.show("Recipe approved", "ok");
      onChanged();
      void load();
    }
  };

  return (
    <div className="space-y-4">
      <Card title="Import recipe drafts">
        <div className="space-y-3">
          <p className="text-sm text-ink-600">
            Recipes are imported as drafts only; they affect stock and food cost after approval. Ingredients must already exist as materials
            (<Link className="underline" href="/master/materials">Materials</Link>) and units must exist in your organization.
          </p>
          <Field label="Recipes (JSON)">
            <Textarea rows={10} className="font-mono text-sm" value={json} onChange={(e) => { setJson(e.target.value); setCheck(null); a.clear(); }} placeholder={RECIPE_EXAMPLE} />
          </Field>
          <Problems error={a.error} rows={a.rows} />
          {check && <p className="text-sm" data-testid="recipe-check">{check.summary.valid} ready, {check.summary.invalid} with problems.</p>}
          {check && check.invalid.length > 0 && <Problems error={null} rows={check.invalid} />}
          <div className="flex gap-2">
            <Button onClick={validate} loading={a.busy === "check"} disabled={!json.trim() || Boolean(a.busy)}>Check</Button>
            <Button variant="primary" onClick={importNow} loading={a.busy === "import"} disabled={!check || check.summary.invalid > 0 || check.summary.valid === 0 || Boolean(a.busy)}>Import drafts</Button>
          </div>
        </div>
      </Card>

      <Card title={`Review and approve (${status.approvedRecipes} approved, ${status.draftRecipes} pending)`}>
        <Problems error={review.error} rows={review.rows} />
        {recipes === null ? (
          <p className="text-sm text-ink-600">Loading…</p>
        ) : recipes.length === 0 ? (
          <p className="text-sm text-ink-600">No recipes yet. You can also add them later on the <Link className="underline" href="/recipes">Recipes</Link> screen.</p>
        ) : (
          <ul className="divide-y">
            {recipes.map((r) => {
              const latest = r.versions[0];
              const approved = r.versions.some((v) => v.status === "APPROVED");
              return (
                <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                  <div>
                    <p className="font-medium">{r.menuItem?.name ?? r.name}</p>
                    <p className="text-xs text-ink-600">Version {latest?.version ?? "–"}: {latest?.status ?? "no version"}{latest?.estimated ? " (estimated quantities)" : ""}</p>
                  </div>
                  {latest?.status === "DRAFT" && latest.estimated ? (
                    <Link className="text-sm underline" href="/recipes">Confirm quantities</Link>
                  ) : latest?.status === "DRAFT" ? (
                    <Button size="sm" variant="success" onClick={() => approve(latest.id)} loading={review.busy === `approve:${latest.id}`} disabled={Boolean(review.busy)}>Approve</Button>
                  ) : approved ? (
                    <Badge tone="ok">Approved</Badge>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- opening stock
type StockRow = { ingredientName: string; quantity: string; unit: string; costPerUnit: string; batchNo: string };
type StockCheck = { summary: { valid: number; invalid: number }; invalid: RowError[] };
type StockResult = { importedCount: number; replayedCount: number; totalValue: string };
const emptyRow = (): StockRow => ({ ingredientName: "", quantity: "", unit: "", costPerUnit: "", batchNo: "" });

export function stockPayload(rows: StockRow[]) {
  return rows
    .filter((r) => r.ingredientName.trim() || r.quantity.trim())
    .map((r) => ({
      ingredientName: r.ingredientName.trim(),
      quantity: r.quantity.trim() === "" ? NaN : Number(r.quantity),
      unit: r.unit.trim(),
      ...(r.costPerUnit.trim() ? { costPerUnit: Number(r.costPerUnit) } : {}),
      ...(r.batchNo.trim() ? { batchNo: r.batchNo.trim() } : {}),
    }));
}

function StockStep({ status, onChanged }: { status: SetupStatus; onChanged: () => void }) {
  const toast = useToast();
  const { outletId, outlet } = useShell();
  const [rows, setRows] = useState<StockRow[]>([emptyRow()]);
  const [check, setCheck] = useState<StockCheck | null>(null);
  const [result, setResult] = useState<StockResult | null>(null);
  const a = useAction();
  const items = stockPayload(rows);
  const edit = (i: number, patch: Partial<StockRow>) => {
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    setCheck(null);
    setResult(null);
    a.clear();
  };

  const validate = async () => {
    const r = await a.run("check", () => api<StockCheck>("/api/setup/opening-stock/validate", { method: "POST", body: { items } }));
    if (r) setCheck(r);
  };
  const importNow = async () => {
    const r = await a.run("import", () => api<StockResult>("/api/setup/opening-stock", { method: "POST", body: { outletId, items } }));
    if (r) {
      setResult(r);
      toast.show(r.importedCount ? `Posted opening stock for ${r.importedCount} item(s)` : "Already posted earlier; nothing changed", "ok");
      onChanged();
    }
  };

  return (
    <Card title={`Opening stock — ${outlet?.name ?? "selected outlet"}`}>
      <div className="space-y-3">
        <p className="text-sm text-ink-600">
          Initializes stock on hand at this outlet as opening balances (no purchase, bill or vendor dues). Each material can be opened once;
          change it later with a stock adjustment or count. Unit is a unit code from your organization (for example kg). {status.openingStockLines} opening line(s) posted so far.
        </p>
        <div className="space-y-2">
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-6">
              <Input aria-label={`Material ${i + 1}`} placeholder="Material name" className="sm:col-span-2" value={r.ingredientName} onChange={(e) => edit(i, { ingredientName: e.target.value })} />
              <Input aria-label={`Quantity ${i + 1}`} placeholder="Qty" inputMode="decimal" value={r.quantity} onChange={(e) => edit(i, { quantity: e.target.value })} />
              <Input aria-label={`Unit ${i + 1}`} placeholder="Unit" value={r.unit} onChange={(e) => edit(i, { unit: e.target.value })} />
              <Input aria-label={`Cost per unit ${i + 1}`} placeholder="Cost / unit" inputMode="decimal" value={r.costPerUnit} onChange={(e) => edit(i, { costPerUnit: e.target.value })} />
              <div className="flex gap-1">
                <Input aria-label={`Batch ${i + 1}`} placeholder="Batch" value={r.batchNo} onChange={(e) => edit(i, { batchNo: e.target.value })} />
                <Button size="sm" variant="ghost" aria-label={`Remove row ${i + 1}`} onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : [emptyRow()])}>✕</Button>
              </div>
            </div>
          ))}
          <Button size="sm" onClick={() => setRows([...rows, emptyRow()])}>Add row</Button>
        </div>
        <Problems error={a.error} rows={a.rows} />
        {check && <p className="text-sm" data-testid="stock-check">{check.summary.valid} ready, {check.summary.invalid} with problems.</p>}
        {check && check.invalid.length > 0 && <Problems error={null} rows={check.invalid} />}
        {result && <p className="text-sm" data-testid="stock-result">Posted {result.importedCount}, already posted {result.replayedCount}; value ₹{result.totalValue}.</p>}
        <div className="flex gap-2">
          <Button onClick={validate} loading={a.busy === "check"} disabled={items.length === 0 || Boolean(a.busy)}>Check</Button>
          <Button variant="primary" onClick={importNow} loading={a.busy === "import"} disabled={!outletId || !check || check.summary.invalid > 0 || check.summary.valid === 0 || Boolean(a.busy)}>Post opening stock</Button>
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- finish
function FinishStep({ status, onChanged }: { status: SetupStatus; onChanged: () => void }) {
  const next = useSearchParams().get("next");
  const a = useAction();
  const complete = async () => {
    const r = await a.run("complete", () => api<{ setupCompleted: boolean }>("/api/setup/complete", { method: "POST" }));
    if (r?.setupCompleted) {
      onChanged();
      // A full page load, not router.push: when the owner reached /setup through the sign-in navigation, the client
      // router still holds that earlier "/dashboard -> /setup" redirect and a push would land back here (desktop E2E,
      // CI run 41368116997). Completing setup happens once; the server's fresh answer is what counts.
      window.location.assign(next && next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard");
    }
  };
  const line = (ok: boolean, text: string) => <li className="flex items-center gap-2"><Badge tone={ok ? "ok" : "warn"}>{ok ? "Done" : "Open"}</Badge>{text}</li>;
  return (
    <Card title="Finish">
      <ul className="mb-4 space-y-2 text-sm">
        {line(status.menuItems > 0, `${status.menuItems} menu items`)}
        {line(status.recipes > 0 && status.draftRecipes === 0, `${status.approvedRecipes} recipes approved, ${status.draftRecipes} not yet approved`)}
        {line(status.openingStockLines > 0, `${status.openingStockLines} opening stock line(s)`)}
      </ul>
      <p className="mb-3 text-sm text-ink-600">Open items do not block completion; you can finish them later from the back office.</p>
      <Problems error={a.error} rows={a.rows} />
      {status.setupCompleted ? (
        <p className="text-sm"><Badge tone="ok">Setup complete</Badge></p>
      ) : (
        <Button variant="primary" onClick={complete} loading={a.busy === "complete"}>Complete setup</Button>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- screen
/** Leave setup now: the dashboard's Getting ready card keeps listing what is still open. */
function FinishLater({ onDone }: { onDone: () => void }) {
  const next = useSearchParams().get("next");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ setupCompleted: boolean }>("/api/setup/complete", { method: "POST" });
      if (r.setupCompleted) {
        onDone();
        window.location.assign(next && next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard");
      }
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="flex flex-col items-end gap-1">
      <Button variant="secondary" onClick={go} loading={busy}>Finish later</Button>
      {error && <span className="text-xs text-bad-700">{error}</span>}
    </span>
  );
}

export function SetupScreen() {
  const [step, setStep] = useState<Step>("menu");
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      setStatus(await api<SetupStatus>("/api/setup/status"));
      setLoadError(null);
    } catch (e) {
      setLoadError(describeError(e));
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title="Restaurant setup" subtitle="Menu, recipes, opening stock and staff" badge={status?.setupCompleted ? <Badge tone="ok">Complete</Badge> : undefined}
        actions={status && !status.setupCompleted ? <FinishLater onDone={refresh} /> : undefined} />
      <FormAlert message={loadError} />
      {status && <FirstBillPath status={status} onMenu={() => setStep("menu")} />}
      {status && (() => {
        const pr = setupProgress(status);
        return (
          <div>
            <div className="flex justify-between text-sm text-ink-700"><span>{pr.done} of 4 steps done</span>{!status.setupCompleted && <span className="text-ink-600">Nothing here is required to start. Use Finish later to go to the dashboard.</span>}</div>
            <div role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={4} aria-valuenow={pr.done} className="mt-1 h-2 w-full overflow-hidden rounded-full bg-ink-100">
              <div className="h-full rounded-full bg-brand-600" style={{ width: `${(pr.done / 4) * 100}%` }} />
            </div>
          </div>
        );
      })()}
      <Tabs
        label="Setup steps"
        value={step}
        onChange={setStep}
        options={[
          { value: "menu", label: `1. Menu${status && setupProgress(status).menu ? " ✓" : ""}` },
          { value: "recipes", label: `2. Recipes${status && setupProgress(status).recipes ? " ✓" : ""}` },
          { value: "stock", label: `3. Opening stock${status && setupProgress(status).stock ? " ✓" : ""}` },
          { value: "staff", label: `4. Staff${status && setupProgress(status).staff ? " ✓" : ""}` },
          { value: "finish", label: "5. Finish" },
        ]}
      />
      {!status ? (
        !loadError && <p className="text-sm text-ink-600">Loading…</p>
      ) : step === "menu" ? (
        <MenuStep status={status} onChanged={refresh} />
      ) : step === "recipes" ? (
        <RecipesStep status={status} onChanged={refresh} />
      ) : step === "stock" ? (
        <StockStep status={status} onChanged={refresh} />
      ) : step === "staff" ? (
        <Card title="Staff">
          <p className="text-sm">
            Add staff on the <Link className="underline" href="/staff">Staff</Link> screen. Creating a login asks you to confirm your password and
            gives each person a one-time link to set their own password.
          </p>
        </Card>
      ) : (
        <FinishStep status={status} onChanged={refresh} />
      )}
    </div>
  );
}
