/**
 * Product editions and the features each one serves (desktop-first separation, Phase 1).
 *
 * RESTORA ships the same server in two editions:
 *   - "hosted": the web deployment (PostgreSQL). Every feature is served, exactly as before.
 *   - "desktop": the installed app (AHAROS_DESKTOP=1, SQLite on 127.0.0.1). The customer-facing and
 *     cloud features below are DEFERRED: their pages, menu entries and APIs answer 404, but their code,
 *     tables and migrations stay in place (docs/archived-features.md), so the database is never altered.
 *
 * Isomorphic (no env access): the server decides the edition (server/config/edition.ts) and hands the
 * enabled list to the client shell, which only uses it to hide entries. Every API re-checks on its own.
 */
export const FEATURES = ["cloudSync", "guestQr", "onlinePayments", "growth", "aggregators", "mobileApps", "hostedOps"] as const;
export type Feature = (typeof FEATURES)[number];
export type Edition = "desktop" | "hosted";

/** What each switch covers (also the index of docs/archived-features.md). */
export const FEATURE_SCOPE: Record<Feature, string> = {
  cloudSync: "Cloud Sync: linking a desktop to the hosted restaurant (/api/cloud, /api/sync, Settings › Cloud sync, the POS sync badge, the background sync loop, device-token sign-in)",
  guestQr: "Guest QR ordering: the storefront (/t, /o, /f, /r, /u), /api/qr, table and restaurant QR codes, table QR scanning",
  onlinePayments: "Online payment gateways (SBI UPI, UPI emulator, Razorpay): gateway payments and gateway connections. Counter payments (cash, card terminal, till UPI) are core and unaffected",
  growth: "Growth: coupons, campaigns, referrals, tiers, consent, guest feedback, growth settings (/api/growth)",
  aggregators: "Ordering platforms: Zomato / Swiggy payouts (Finance › Aggregators) and aggregator / third-party POS connections",
  mobileApps: "Captain and Manager phone apps (/captain, /manager, /api/mobile): phones cannot reach a desktop's 127.0.0.1 server",
  hostedOps: "Endpoints only a public server receives: provider webhooks (/api/webhooks) and Vercel Cron (/api/cron)",
};

const KNOWN = new Set<string>(FEATURES);

/** A comma list of feature names (unknown names are ignored, never an error). */
export function parseFeatureList(v: string | undefined | null): Set<Feature> {
  return new Set((v ?? "").split(",").map((s) => s.trim()).filter((s): s is Feature => KNOWN.has(s)));
}

/** Hosted serves everything; desktop serves only what was explicitly re-enabled. */
export function featureEnabled(feature: Feature, edition: Edition, reenabled: ReadonlySet<Feature> = new Set()): boolean {
  return edition === "hosted" || reenabled.has(feature);
}

export function enabledFeatures(edition: Edition, reenabled: ReadonlySet<Feature> = new Set()): Feature[] {
  return FEATURES.filter((f) => featureEnabled(f, edition, reenabled));
}
