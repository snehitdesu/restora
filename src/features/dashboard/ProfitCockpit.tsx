"use client";

/**
 * Owner profit cockpit (roadmap G-20): the last 7 completed business days' profit picture for the selected outlet
 * (services/profitCockpit.ts via GET /api/analytics/owner-profit). Shown with the Owner view (`dashboard.owner`).
 *
 * Every card says what it is based on and offers one action. A figure that cannot be stated honestly is replaced by why:
 * a food-cost % from less than half of the sales is "Not enough recipes yet", a week without a stock count says so
 * (never ₹0), and a section the person may not see says that instead of a number.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { ApiError, describeError } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { formatDate, formatMoney } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Skeleton } from "@/components/ui/States";
import type { CockpitDish, ProfitCockpit as Cockpit } from "@/server/services/profitCockpit";

export const PROFIT_COCKPIT_PATH = "/api/analytics/owner-profit";
const MIN_COVERAGE = 50; // services/profitCockpit.ts COCKPIT_COVERAGE_MIN (kept in step by tests/ui/profit-cockpit.test.tsx)

const NOT_ALLOWED = "Not available to your role";
const big = "font-display text-[1.65rem] font-semibold leading-8 tabular-nums text-ink-900";
const muted = "text-base font-semibold text-ink-700";

function Card({ title, children, basis, action }: { title: string; children: ReactNode; basis?: ReactNode; action?: { href: string; label: string } | null }) {
  return (
    <article aria-label={title} className="flex h-full flex-col rounded-xl border border-ink-200/70 bg-paper p-4 shadow-card">
      <h3 className="eyebrow">{title}</h3>
      <div className="mt-1.5 flex-1">{children}</div>
      {basis && <p className="mt-1 text-xs text-ink-600">{basis}</p>}
      {action && (
        <Link href={action.href} className="mt-2 inline-flex min-h-11 items-center self-start text-sm font-semibold text-ink-900 underline underline-offset-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500">
          {action.label}
        </Link>
      )}
    </article>
  );
}

function DishList({ dishes, show }: { dishes: CockpitDish[]; show: "contribution" | "margin" }) {
  if (!dishes.length) return <p className={muted}>None this week</p>;
  return (
    <ol className="space-y-1 text-sm">
      {dishes.map((d) => (
        <li key={d.menuItemId} className="flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="font-semibold text-ink-900">{d.name}</span>
          <span className="tabular-nums text-ink-700">
            {show === "contribution" ? `${formatMoney(d.totalMargin)} · ${d.marginPct}% margin` : `${d.marginPct}% margin · ${d.sold} sold`}
            {d.highCost && <span className="ml-1 font-semibold text-warn-700">food cost above 38%</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function ProfitCockpit({ outletId, timeZone }: { outletId: string; timeZone?: string }) {
  const q = useQuery<Cockpit>(PROFIT_COCKPIT_PATH, { outletId });
  const c = q.data;
  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 id="profit-cockpit-h" className="text-sm font-semibold tracking-[-0.01em] text-ink-900">Profit · last {c?.window.days ?? 7} days</h2>
        <p className="text-xs text-ink-500">{c ? `${formatDate(c.window.from, timeZone)} to ${formatDate(c.window.to, timeZone)}, completed days (today is not counted)` : q.loading ? "Loading the week's figures…" : ""}</p>
      </div>
      <Button size="sm" onClick={q.reload} loading={q.loading} aria-label="Refresh profit figures"><Icon name="refresh" /> Refresh</Button>
    </div>
  );

  if (q.error && !c) {
    const forbidden = q.error instanceof ApiError && q.error.kind === "forbidden";
    return (
      <section aria-labelledby="profit-cockpit-h" className="space-y-3">
        {header}
        <div role="alert" className="rounded-xl border border-bad-200 bg-bad-50 px-4 py-3 text-sm text-bad-700">
          <p className="font-semibold">{forbidden ? "The profit view is not available to your role." : "Couldn't load the week's profit figures."}</p>
          {!forbidden && <p className="mt-0.5">{describeError(q.error)} Use Refresh to try again; nothing else on this page is affected.</p>}
        </div>
      </section>
    );
  }
  if (!c) {
    return (
      <section aria-labelledby="profit-cockpit-h" aria-busy="true" className="space-y-3">
        {header}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-36 w-full rounded-xl" />)}</div>
      </section>
    );
  }

  const fc = c.foodCost;
  const notEnough = fc.state === "NOT_ENOUGH_RECIPES";
  return (
    <section aria-labelledby="profit-cockpit-h" aria-busy={q.loading} className="space-y-3">
      {header}
      {Boolean(q.error) && <p role="alert" className="text-xs text-bad-700">Refresh failed ({describeError(q.error)}); showing the earlier figures.</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card
          title="Food cost"
          basis={fc.state === "OK" ? `${formatMoney(fc.costedCost)} cost on ${formatMoney(fc.costedSales)} of sales with a recipe cost · ${fc.coveragePct}% of sales carry one (before refunds)`
            : notEnough ? `Only ${fc.coveragePct}% of sales carry a recipe cost; a food-cost % needs at least ${MIN_COVERAGE}%`
            : "No settled sales in these days"}
          action={fc.state === "OK" ? { href: "/analytics/menu-engineering", label: "See each dish's cost" } : notEnough ? { href: "/recipes", label: "Add recipes" } : null}
        >
          {fc.state === "OK" ? <p className={big}>{fc.pct}%</p> : <p className={muted}>{notEnough ? "Not enough recipes yet" : "No sales"}</p>}
        </Card>
        <Card
          title="Gross profit on costed dishes"
          basis={fc.state === "OK" ? `Sales with a recipe cost minus that cost; ${formatMoney(fc.soldValue)} sold in all (before refunds)` : "Shown once enough sales carry a recipe cost"}
          action={fc.state === "OK" ? { href: "/inventory/variance", label: "See food-cost leakage" } : null}
        >
          {fc.state === "OK" ? <p className={big}>{formatMoney(fc.grossProfit)}</p> : <p className={muted}>{notEnough ? "Not enough recipes yet" : "No sales"}</p>}
        </Card>
        {c.dishes.state === "OK" ? (
          <>
            <Card title="Best dishes" basis="Most margin earned (margin at today's price and plate cost × portions sold)" action={{ href: "/analytics/menu-engineering", label: "Open menu engineering" }}>
              <DishList dishes={c.dishes.best} show="contribution" />
            </Card>
            <Card
              title="Weakest dishes"
              basis="Lowest margin % among dishes that sold"
              action={(() => {
                const recost = c.dishes.weakest.find((d) => d.highCost);
                return recost ? { href: "/recipes", label: `Re-cost ${recost.name}` } : { href: "/analytics/menu-engineering", label: "Open menu engineering" };
              })()}
            >
              <DishList dishes={c.dishes.weakest} show="margin" />
            </Card>
          </>
        ) : (
          <Card title="Best and weakest dishes" basis={c.dishes.state === "INSUFFICIENT" ? c.dishes.reason : undefined} action={c.dishes.state === "INSUFFICIENT" ? { href: "/recipes", label: "Add recipes" } : null}>
            <p className={muted}>{c.dishes.state === "NOT_ALLOWED" ? NOT_ALLOWED : "Not enough costed dishes yet"}</p>
          </Card>
        )}
        <Card
          title="Stock missing at counts"
          basis={c.countLoss.state === "OK" ? `${c.countLoss.top.name}: ${c.countLoss.top.qty}${c.countLoss.top.unit ? ` ${c.countLoss.top.unit}` : ""} short · ${formatMoney(c.countLoss.totalCost)} missing in all, ${plural(c.countLoss.counts, "count")}`
            : c.countLoss.state === "NO_LOSS" ? `${plural(c.countLoss.counts, "count")} found nothing missing`
            : c.countLoss.state === "NO_COUNT" ? "Counts show stock that left without a sale or wastage record" : undefined}
          action={c.countLoss.state === "OK" ? { href: "/inventory/counts", label: `Recount ${c.countLoss.top.name}` } : c.countLoss.state === "NOT_ALLOWED" ? null : { href: "/inventory/counts", label: "Count stock" }}
        >
          {c.countLoss.state === "OK" ? <p className={big}>{formatMoney(c.countLoss.top.cost)}</p>
            : <p className={muted}>{c.countLoss.state === "NO_COUNT" ? `No stock count in these ${c.window.days} days` : c.countLoss.state === "NO_LOSS" ? "Nothing missing" : NOT_ALLOWED}</p>}
        </Card>
        <Card
          title="Wastage"
          basis={c.wastage.state === "OK" ? `Wastage, spoilage and staff meals at cost${c.wastage.topName ? ` · largest: ${c.wastage.topName} ${formatMoney(c.wastage.topCost ?? 0)}` : ""}` : c.wastage.state === "NONE" ? "Wastage, spoilage and staff meals recorded at cost" : undefined}
          action={c.wastage.state === "NOT_ALLOWED" ? null : { href: "/inventory/wastage", label: c.wastage.state === "OK" ? "See wastage" : "Record wastage" }}
        >
          {c.wastage.state === "OK" ? <p className={big}>{formatMoney(c.wastage.cost)}</p> : <p className={muted}>{c.wastage.state === "NONE" ? "None recorded" : NOT_ALLOWED}</p>}
        </Card>
        <Card
          title="Supplier price rises"
          basis={c.priceRises.state === "NOT_ALLOWED" ? undefined : `Newest receipt against the earlier average, last ${c.priceRises.days} days`}
          action={c.priceRises.state === "NOT_ALLOWED" ? null : { href: "/procurement/prices", label: "See supplier prices" }}
        >
          {c.priceRises.state === "OK" ? (
            <>
              <p className={big}>{plural(c.priceRises.count, "material")}</p>
              <ul className="mt-1 space-y-0.5 text-sm text-ink-700">
                {c.priceRises.rises.map((r) => (
                  <li key={r.materialId}><span className="font-semibold text-ink-900">{r.material}</span> +{r.changePct}% ({formatMoney(r.latest)} vs {formatMoney(r.prior)}) from {r.vendor}</li>
                ))}
              </ul>
            </>
          ) : <p className={muted}>{c.priceRises.state === "NONE" ? "No price rises" : NOT_ALLOWED}</p>}
        </Card>
      </div>
    </section>
  );
}
