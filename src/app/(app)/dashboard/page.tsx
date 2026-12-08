import Link from "next/link";
import { prisma } from "@/server/db/client";
import { requireShell } from "@/lib/auth/shell";
import { checkSetupRequired } from "@/lib/auth/setupCheck";
import { dayPartSales, salesSummary } from "@/server/services/analytics";
import { countOrders } from "@/server/services/orders";
import { kitchenTicketCounts } from "@/server/services/kot";
import { countOnlineRequests, countOpenReservations } from "@/server/services/reservations";
import { listAnomalies } from "@/server/services/anomaly";
import { getOnlineOrderingState, listTables } from "@/server/services/masterData";
import { lowStock } from "@/server/services/inventory";
import { businessDayRange } from "@/domain/time";
import { outletDayCalendar } from "@/server/services/businessDay";
import { formatMoney } from "@/lib/format";
import { Badge } from "@/components/ui/Badge";
import { MetricCard } from "@/components/ui/Page";
import { AlertStrip } from "@/components/ui/AlertStrip";
import { HourlySalesChart } from "@/components/charts/Charts";
import { fillHours } from "@/components/charts/series";
import { compareTrend } from "@/lib/trend";
import { recoverySetupGaps, type RecoveryGap } from "@/server/auth/recoveryCodes";
import { taxWithoutGstin } from "@/server/services/invoicing";
import { OwnerHeadlines } from "@/features/dashboard/OwnerHeadlines";
import { OwnerOverviewCards } from "@/features/dashboard/OwnerOverview";
import { ProfitCockpit } from "@/features/dashboard/ProfitCockpit";
import { OnlineOrderingSwitch } from "@/features/dashboard/OnlineOrderingSwitch";
import { outletSetupStatus } from "@/server/services/outletSetup";
import { takeawayWaitSummary } from "@/server/services/waitTimes";
import { soldOutNow } from "@/server/services/soldOutBoard";
import { failedPrintCount } from "@/server/services/supportDiagnostics";
import { deviceHealth } from "@/server/services/deviceHealth";
import { DATA_CHECK_WORDS, menuDataQuality } from "@/server/services/menuDataQuality";

export const dynamic = "force-dynamic";
export const metadata = { title: "Dashboard — RESTORA" };

type Tile<T> = { ok: true; value: T } | { ok: false } | null;

/** Run a tile query only if permitted; a failure degrades that tile, not the page. */
async function tile<T>(allowed: boolean, fn: () => Promise<T>): Promise<Tile<T>> {
  if (!allowed) return null;
  try {
    return { ok: true, value: await fn() };
  } catch {
    return { ok: false };
  }
}

const RECOVERY_GAP_TEXT: Record<RecoveryGap, string> = {
  no_codes: "You have no unused recovery codes. Without them, or a second owner, a lost password locks you out.",
  few_codes: "You have two or fewer unused recovery codes left. Generate a new set.",
  email_not_verified: "Your email address is not confirmed, so password reset links cannot be emailed to you.",
  sole_owner: "You are the only owner. Adding a second trusted owner with their own email is recommended.",
};

const unavailable = <span className="text-base font-normal text-bad-700">Unavailable</span>;
const DAY_MS = 24 * 60 * 60 * 1000;
const VS = "this time yesterday";

export default async function DashboardPage() {
  const { shell, ctx } = await requireShell("/dashboard");
  await checkSetupRequired(ctx, "/dashboard"); // owner onboarding (page-level: see (app)/layout.tsx)
  const outlet = shell.outlets.find((o) => o.id === shell.outletId);
  if (!outlet) {
    return <p className="text-sm text-ink-500">You don&apos;t have access to any active outlet yet. Ask a manager to add you to an outlet.</p>;
  }
  const has = new Set(shell.permissions);
  // Owner Dashboard Slice 1A (dashboard.owner: Owner, Admin). Its net sales and AOV replace the operations tiles of the
  // same name for these users: the operations AOV is tax-inclusive over every settled order, the owner AOV is ex-tax
  // over paying orders (SD-4 / SD-15), and two different "average order value" figures on one screen would mislead.
  const ownerView = has.has("dashboard.owner");
  // The outlet's business day (its day-start calendar), the same day the day close and reports use.
  const today = businessDayRange(new Date(), await outletDayCalendar(prisma, outlet.id));

  // Started alongside the tiles; a failure only hides the notice.
  const recoveryGapsPending = recoverySetupGaps(prisma, shell.user.id).catch(() => [] as RecoveryGap[]);
  // Tax charged with no seller GSTIN: not blocked, but never silent (services/invoicing.ts taxWithoutGstin).
  const taxGapPending = tile(has.has("finance.view"), () => taxWithoutGstin(prisma, ctx, outlet.id));
  const now = new Date();
  const [sales, salesPrev, hourly, openOrderCount, kitchen, openBookings, anomalies, tables, stockAlerts, onlineRequests] = await Promise.all([
    tile(has.has("reports.view"), () => salesSummary(prisma, ctx, { outletId: outlet.id, from: today.start, to: new Date(today.end.getTime() - 1) })),
    // Trend baseline: the previous business day up to the same time of day (a half day vs a whole day always "falls").
    // Not for the owner view: its net sales / AOV tiles (the only users of this baseline) are hidden there.
    tile(has.has("reports.view") && !ownerView, () => salesSummary(prisma, ctx, { outletId: outlet.id, from: new Date(today.start.getTime() - DAY_MS), to: new Date(now.getTime() - DAY_MS) })),
    tile(has.has("reports.view"), () => dayPartSales(prisma, ctx, { outletId: outlet.id, from: today.start, to: now })),
    tile(has.has("order.view"), () => countOrders(prisma, ctx, { outletId: outlet.id, active: true })),
    // No kitchen display at this outlet: tickets only print and close at payment, so a count would mislead.
    tile(has.has("kot.view") && outlet.kdsEnabled, () => kitchenTicketCounts(prisma, ctx, outlet.id)),
    tile(has.has("reservation.manage"), () => countOpenReservations(prisma, ctx, { outletId: outlet.id, from: today.start, to: today.end })),
    tile(has.has("anomaly.view"), () => listAnomalies(prisma, ctx, { outletId: outlet.id, status: "OPEN", take: 5 })),
    tile(has.has("order.view") || has.has("reservation.manage") || has.has("outlet.manage"), () => listTables(prisma, ctx, outlet.id)),
    tile(has.has("inventory.view"), () => lowStock(prisma, ctx, outlet.id)),
    // Guest table requests waiting for staff to confirm (they are for later days, so "Reservations today" does not show them).
    tile(has.has("reservation.manage"), () => countOnlineRequests(prisma, ctx, outlet.id)),
  ]);

  const availableTables = tables?.ok ? tables.value.filter((t) => t.status === "AVAILABLE").length : 0;
  const prev = salesPrev?.ok ? salesPrev.value : null;
  const salesTrend = sales?.ok && prev ? compareTrend(sales.value.netSales, prev.netSales, { higherIsGood: true, vs: VS }) : undefined;
  const aovTrend = sales?.ok && prev ? compareTrend(sales.value.aov, prev.aov, { higherIsGood: true, vs: VS }) : undefined;
  // The one-tap pause for guest ordering and table requests (outlet managers; only where the guest QR site is offered).
  const onlinePause = await tile(has.has("outlet.manage") && shell.features.includes("guestQr"), () => getOnlineOrderingState(prisma, ctx, outlet.id));
  // "Getting ready": what a new outlet still needs. Shown only while something is missing.
  const setup = await tile(has.has("outlet.manage"), () => outletSetupStatus(prisma, ctx, outlet.id));
  const wait = await tile(has.has("reports.view"), () => takeawayWaitSummary(prisma, ctx, outlet.id, today.start, today.end));
  const soldOut = await tile(has.has("menu.availability"), () => soldOutNow(prisma, ctx, outlet.id));
  const failedPrints = await tile(has.has("outlet.manage"), () => failedPrintCount(prisma, ctx, outlet.id, new Date(now.getTime() - DAY_MS)));
  const devices = await tile(has.has("outlet.manage"), () => deviceHealth(prisma, ctx, outlet.id, now));
  const dataQuality = await tile(has.has("outlet.manage"), () => menuDataQuality(prisma, ctx, outlet.id));
  const recoveryGaps = await recoveryGapsPending;
  const taxGap = await taxGapPending;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow !text-brand-700">Today&apos;s operations</p>
          <h1 className="font-display text-[1.9rem] font-semibold leading-tight">{outlet.name}</h1>
          <p className="text-sm text-ink-500">Business day {today.date} · {outlet.timezone}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {has.has("order.create") && (
            <Link href="/pos" className="inline-flex h-11 items-center whitespace-nowrap rounded-lg bg-action-brand px-4 lg:h-10 text-sm font-medium text-white shadow-xs hover:bg-action-brand-hover">
              Open POS
            </Link>
          )}
          {has.has("order.create") && shell.features.includes("mobileApps") && (
            <Link href="/captain" className="inline-flex h-11 items-center whitespace-nowrap rounded-lg border lg:h-10 border-ink-300 bg-paper px-4 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50">
              Captain app
            </Link>
          )}
          {has.has("kot.view") && outlet.kdsEnabled && (
            <Link href="/kitchen" className="inline-flex h-11 items-center whitespace-nowrap rounded-lg border lg:h-10 border-ink-300 bg-paper px-4 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50">
              Kitchen display
            </Link>
          )}
          {/* The two things an owner opens every day (UX fix list 2026-11-25). */}
          {has.has("reports.view") && (
            <Link href="/reports/day-summary" className="inline-flex h-11 items-center whitespace-nowrap rounded-lg border lg:h-10 border-ink-300 bg-paper px-4 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50">
              Day summary
            </Link>
          )}
          {has.has("finance.view") && (
            <Link href="/finance/money-desk" className="inline-flex h-11 items-center whitespace-nowrap rounded-lg border lg:h-10 border-ink-300 bg-paper px-4 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50">
              Close the day
            </Link>
          )}
          {has.has("growth.manage") && has.has("customer.view") && shell.features.includes("growth") && (
            <Link href="/customers/campaigns" className="inline-flex h-11 items-center whitespace-nowrap rounded-lg border lg:h-10 border-ink-300 bg-paper px-4 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50">
              WhatsApp today
            </Link>
          )}
        </div>
      </div>

      {(recoveryGaps.length > 0 || (taxGap?.ok && taxGap.value)) && (
        <div className="space-y-2" aria-label="Needs attention" role="group">
          {recoveryGaps.length > 0 && (
            <AlertStrip id="owner-recovery" title="Owner account recovery is not fully set up" action={{ href: "/account/security", label: "Open Account security" }}>
              <ul className="list-disc space-y-0.5 pl-5">
                {recoveryGaps.map((g) => <li key={g}>{RECOVERY_GAP_TEXT[g]}</li>)}
              </ul>
            </AlertStrip>
          )}
          {taxGap?.ok && taxGap.value && (
            <AlertStrip id="tax-no-gstin" title="Tax is charged, but no GSTIN is set" action={{ href: "/settings/organization", label: "Open organization settings" }}>
              <p>
                {taxGap.value.taxedItems} menu {taxGap.value.taxedItems === 1 ? "item charges" : "items charge"} tax at this outlet. Without a GSTIN, bills show it as &ldquo;Tax&rdquo; (no CGST / SGST) and
                reports and accounting exports keep it apart as unclassified tax. The owner / accountant must set the confirmed GSTIN and legal name, or decide how this tax is treated.
              </p>
            </AlertStrip>
          )}
        </div>
      )}


      {ownerView && <OwnerHeadlines key={outlet.id} outletId={outlet.id} timeZone={outlet.timezone} />}
      {ownerView && <ProfitCockpit key={`pc-${outlet.id}`} outletId={outlet.id} timeZone={outlet.timezone} />}
      {ownerView && <OwnerOverviewCards key={`ov-${outlet.id}`} outletId={outlet.id} />}

      {onlinePause?.ok && <OnlineOrderingSwitch key={`${outlet.id}:${onlinePause.value.paused}`} outletId={outlet.id} initialPaused={onlinePause.value.paused} />}

      <section aria-label="Today" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {sales && !ownerView && (
          <div className="col-span-2 lg:col-span-1">
            <MetricCard emphasis tone="accent" icon="wallet" label="Net sales today (before tax)" value={sales.ok ? formatMoney(sales.value.netSales) : unavailable} trend={salesTrend}
              hint={sales.ok ? `${sales.value.orders} settled orders${salesTrend ? ` \u00B7 vs ${VS}` : ""}` : undefined} />
          </div>
        )}
        {openOrderCount && <MetricCard tone="brand" icon="receipt" label="Open orders" info="Orders taken and not yet paid or cancelled, at the counter, at tables and from guests' QR codes." value={openOrderCount.ok ? openOrderCount.value : unavailable} hint="Not yet paid or cancelled" />}
        {kitchen && <MetricCard tone={kitchen.ok && kitchen.value.ready > 0 ? "ok" : "brand"} icon="kitchen" href={has.has("kot.view") ? "/kitchen" : undefined} label="Kitchen tickets" value={kitchen.ok ? kitchen.value.total : unavailable} hint={kitchen.ok ? `${kitchen.value.ready} ready to serve` : undefined} />}
        {openBookings && <MetricCard tone="neutral" icon="calendar" href="/reservations" label="Reservations today" info="Table bookings for today that are booked, confirmed or seated. Open Reservations to see them." value={openBookings.ok ? openBookings.value : unavailable} hint="Booked, confirmed or seated" />}
        {wait && <MetricCard tone="neutral" icon="clock" href="/analytics/prep-times" label="Takeaway order to bill" info="How long takeaway guests wait, from the order to the paid bill, on average today." value={wait.ok ? (wait.value.averageMinutes === null ? <span className="text-base font-normal text-ink-600">No takeaway orders yet</span> : `${wait.value.averageMinutes} min`) : unavailable}
          hint={wait.ok && wait.value.count > 0 ? `${wait.value.count} paid takeaway ${wait.value.count === 1 ? "order" : "orders"} · 9 in 10 done within ${wait.value.p90Minutes} min` : "Average, today"} />}
        {soldOut?.ok && soldOut.value.count > 0 && <MetricCard tone="warn" icon="box" href="/menu" label="Sold out now" value={soldOut.value.count}
          hint={`${soldOut.value.names.join(", ")}${soldOut.value.more ? ` and ${soldOut.value.more} more` : ""}`} />}
        {dataQuality?.ok && dataQuality.value.problems > 0 && <MetricCard tone="warn" icon="alert" href="/menu" label="Menu data to fix" info="Dishes that cannot be costed or taxed correctly yet: for example no approved recipe, an unusual GST rate, or ingredients without a cost. Fixing them makes food cost and stock right." value={dataQuality.value.problems}
          hint={dataQuality.value.checks.map((c) => `${c.count} ${DATA_CHECK_WORDS[c.key]}`).join("; ")} />}
        {devices?.ok && devices.value.problems > 0 && <MetricCard tone="warn" icon="alert" href="/settings/printers" label="Devices need attention" value={devices.value.problems}
          hint={devices.value.devices.filter((x) => x.state === "problem").map((x) => x.name).join(", ")} />}
        {failedPrints?.ok && failedPrints.value > 0 && <MetricCard tone="warn" icon="alert" href="/settings/printers" label="Failed prints (24 h)" info="Bills or kitchen tickets that did not reach a printer in the last 24 hours." value={failedPrints.value} hint="Check the printer: power, paper, connection" />}
        {onlineRequests && <MetricCard tone={onlineRequests.ok && onlineRequests.value > 0 ? "warn" : "neutral"} icon="calendar" href="/reservations" label="Table requests to confirm" value={onlineRequests.ok ? onlineRequests.value : unavailable} hint="Sent by guests from the QR page" />}
      </section>

      {/* Setup items fold away once the outlet is ready to open (UI pass 8); the day's figures come first. */}
      {setup?.ok && setup.value.steps.some((s) => !s.done) && (
        <details open={!setup.value.readyToOpen} aria-label="Getting ready" data-testid="setup-card" className="rounded-lg border border-ink-200 bg-paper px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium text-ink-900">
            Getting ready {setup.value.readyToOpen ? <Badge tone="ok">Ready to open</Badge> : <Badge tone="warn">Not ready to open</Badge>}
          </summary>
          <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
            {setup.value.steps.map((s) => (
              <li key={s.id} className="flex items-start gap-2" data-done={s.done}>
                <span aria-hidden className={s.done ? "text-ok-600" : s.required ? "text-bad-600" : "text-ink-400"}>{s.done ? "✓" : s.required ? "✗" : "○"}</span>
                <span className={s.done ? "text-ink-500" : "text-ink-900"}>{s.label}{!s.done && <span className="text-ink-500"> ({s.required ? "needed" : "optional"}, in {s.where})</span>}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {(sales || tables || stockAlerts) && (
        <section aria-label="Supporting metrics" className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          {sales && !ownerView && <MetricCard tone="accent" icon="chart" label="Average order value (before tax)" value={sales.ok ? formatMoney(sales.value.aov) : unavailable} trend={aovTrend} hint="Settled orders today" />}
          {tables && <MetricCard tone="ok" icon="table" href="/tables" label="Open tables" value={tables.ok ? `${availableTables} / ${tables.value.length}` : unavailable} hint="Available now" />}
          {stockAlerts && <MetricCard tone={stockAlerts.ok && stockAlerts.value.length > 0 ? "warn" : "ok"} icon="box" href={has.has("purchase.view") ? "/procurement/reorder" : "/inventory"} label="Low stock" value={stockAlerts.ok ? stockAlerts.value.length : unavailable} hint={has.has("purchase.view") ? "At or below reorder level \u00B7 open reorder" : "At or below reorder level"} />}
        </section>
      )}

      {hourly && (
        <section aria-labelledby="hourly-h" className="rounded-xl border border-ink-200/70 bg-paper shadow-card">
          <div className="flex items-baseline justify-between gap-2 border-b border-ink-200/70 px-4 py-2.5">
            <h2 id="hourly-h" className="text-sm font-semibold tracking-[-0.01em]">Sales by hour today</h2>
            {has.has("reports.view") && <Link href="/analytics" className="text-xs font-semibold text-brand-700 hover:underline">Open analytics</Link>}
          </div>
          <div className="px-2 py-3 sm:px-4">
            {hourly.ok ? <HourlySalesChart hours={fillHours(hourly.value)} /> : <p className="px-2 text-sm text-bad-700">Couldn&apos;t load hourly sales.</p>}
          </div>
        </section>
      )}

      {anomalies && (
        <section aria-labelledby="anomalies-h" className="rounded-xl border border-ink-200/70 bg-paper shadow-card">
          <h2 id="anomalies-h" className="border-b border-ink-200/70 px-4 py-2.5 text-sm font-semibold tracking-[-0.01em]">Open anomalies</h2>
          {!anomalies.ok ? (
            <p className="px-4 py-3 text-sm text-bad-700">Couldn&apos;t load anomalies.</p>
          ) : anomalies.value.items.length === 0 ? (
            <p className="px-4 py-3 text-sm text-ink-500">Nothing needs attention.</p>
          ) : (
            <ul className="divide-y divide-ink-100">
              {anomalies.value.items.map((a) => (
                <li key={a.id} className="flex items-start gap-3 px-4 py-2.5 text-sm">
                  <Badge dot tone={a.severity === "HIGH" || a.severity === "CRITICAL" ? "bad" : "warn"}>{a.severity}</Badge>
                  <span className="text-ink-700">{a.message}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {!ownerView && !sales && !openOrderCount && !kitchen && !openBookings && !anomalies && (
        <p className="text-sm text-ink-500">Your role has no dashboard widgets at this outlet. Use the navigation to reach your screens.</p>
      )}
    </div>
  );
}
