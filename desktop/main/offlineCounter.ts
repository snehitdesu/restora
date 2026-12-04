/**
 * rc.10 offline billing on a cloud-mode counter (docs/rc10-offline-billing-plan.md §2-3): watch the internet, keep the
 * counter's own engine ready with a fresh snapshot, switch the window to offline billing when the cloud cannot be
 * reached, and send the offline bills (then switch back) when it can.
 *
 * No Electron here: main.ts supplies the side effects (start the engine, set the window's cookie, load a page, show a
 * notice), so every rule below is tested in tests/desktop/offline-counter.test.ts.
 *
 * Rules:
 *  - Offline = several health checks in a row failed at the network level or with 5xx. Any HTTP answer below 500 means
 *    the internet works (a 401 is an expired session, not an outage).
 *  - Offline billing starts only with a snapshot imported and the signed-in person known; otherwise the counter says why.
 *  - New offline bills stop at the end of the business day the counter went offline in (engine enforces billUntil).
 *  - Back online: bills are sent one at a time in the engine's order; 2xx closes one, 409/422 is a refusal (CONFLICT,
 *    halts the paid queue, the Owner is told), anything else is a retry later. The window goes back to the cloud only
 *    when nothing is left to send or the queue is halted (then billing continues online, and the halted bill waits).
 */

export type Person = { userId: string; name: string };
export type EngineCall = (body: Record<string, unknown>) => Promise<unknown>;
export type OutboxAnswer = { items: Array<{ opId: string; payload: unknown }>; halted: { opId: string; invoiceNumber: string; error: string } | null; pending: number };

export type OfflineCounterDeps = {
  cloudOrigin: string;
  stationToken: string;
  fetchImpl?: typeof fetch;
  /** Start (once) the counter's engine on its own offline database; returns its origin. */
  ensureEngine: () => Promise<string>;
  /** Talk to the engine's /api/desktop/offline-engine with the desktop token. */
  engine: EngineCall;
  /** The person signed in on the cloud site in this window, or null (signed out / not reachable). */
  cloudPerson: () => Promise<Person | null>;
  loadPerson: () => Person | null;
  savePerson: (p: Person) => void;
  writeState: (s: { offlineSince: string | null; billUntil: string | null }) => void;
  switchToLocal: (engineOrigin: string, session: { token: string; expiresAt: string }) => Promise<void>;
  switchToCloud: () => Promise<void>;
  notify: (message: string) => void;
  log: { info(m: string): void; warn(m: string): void; error(m: string): void };
  now?: () => Date;
};

export const HEALTH_INTERVAL_MS = 10_000;
export const FAILURES_TO_GO_OFFLINE = 3;
export const SUCCESSES_TO_GO_ONLINE = 2;
export const SNAPSHOT_REFRESH_MS = 15 * 60_000;
export const STATUS_INTERVAL_MS = 60_000;

/** The next start of a business day ("HH:MM" in the outlet's time zone) after `from`. */
export function businessDayEnd(from: Date, timeZone: string, startsAt: string): Date {
  const [h, m] = startsAt.split(":").map(Number);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(from).map((p) => [p.type, p.value]));
  const offsetMin = tzOffsetMinutes(from, timeZone);
  const localNow = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  let boundary = Date.UTC(+parts.year, +parts.month - 1, +parts.day, h || 0, m || 0);
  if (boundary <= localNow) boundary += 24 * 3_600_000;
  return new Date(boundary - offsetMin * 60_000);
}

function tzOffsetMinutes(at: Date, timeZone: string): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const mm = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
  if (!mm) return 0;
  return (mm[1] === "-" ? -1 : 1) * (Number(mm[2]) * 60 + Number(mm[3] ?? 0));
}

type Snapshot = { counter: { series: string }; tables: { outlet?: Array<{ timezone?: string }>; outletDayRule?: Array<{ startsAt?: string; effectiveFrom?: string }> } };

export class OfflineCounter {
  private failures = 0;
  private successes = 0;
  private offline = false;
  private engineOrigin: string | null = null;
  private dayRule: { timeZone: string; startsAt: string } = { timeZone: "Asia/Kolkata", startsAt: "00:00" };
  private snapshotAt = 0;
  private enabled = false;
  private syncing = false;
  private lastHalt = "";
  private offlineSince: string | null = null;

  constructor(private readonly d: OfflineCounterDeps) {}

  private get fetch() {
    return this.d.fetchImpl ?? fetch;
  }
  private now() {
    return this.d.now ? this.d.now() : new Date();
  }
  get isOffline() {
    return this.offline;
  }
  get isEnabled() {
    return this.enabled;
  }

  /** One health check against the cloud: true = the internet works (any answer below 500). */
  async cloudReachable(): Promise<boolean> {
    try {
      const r = await this.fetch(`${this.d.cloudOrigin}/api/health/live`, { signal: AbortSignal.timeout(5_000), cache: "no-store" });
      return r.status < 500;
    } catch {
      return false;
    }
  }

  /** While online: refresh the snapshot (if due) and remember who is signed in. */
  async refreshWhileOnline(force = false): Promise<void> {
    const p = await this.d.cloudPerson().catch(() => null);
    if (p) this.d.savePerson(p);
    if (!force && Date.now() - this.snapshotAt < SNAPSHOT_REFRESH_MS) return;
    const r = await this.fetch(`${this.d.cloudOrigin}/api/desktop/offline-snapshot`, { headers: { authorization: `Bearer ${this.d.stationToken}` }, signal: AbortSignal.timeout(60_000), cache: "no-store" });
    if (r.status === 409 || r.status === 404) {
      if (this.enabled) this.d.log.info("Offline billing is off for this counter");
      this.enabled = false;
      return;
    }
    const json = (await r.json().catch(() => null)) as { ok?: boolean; data?: Snapshot } | null;
    if (!r.ok || !json?.ok || !json.data) throw new Error(`snapshot answered ${r.status}`);
    const snap = json.data;
    this.engineOrigin = await this.d.ensureEngine();
    await this.d.engine({ action: "import", snapshot: snap });
    const tz = snap.tables.outlet?.[0]?.timezone ?? "Asia/Kolkata";
    const rules = [...(snap.tables.outletDayRule ?? [])].filter((x) => x.startsAt).sort((a, b) => String(b.effectiveFrom).localeCompare(String(a.effectiveFrom)));
    this.dayRule = { timeZone: tz, startsAt: rules[0]?.startsAt ?? "00:00" };
    this.snapshotAt = Date.now();
    this.enabled = true;
    this.d.log.info(`Offline billing ready (series ${snap.counter.series})`);
  }

  /** One tick of the health monitor. */
  async tick(): Promise<void> {
    const up = await this.cloudReachable();
    if (up) {
      this.failures = 0;
      this.successes++;
      if (this.offline && this.successes >= SUCCESSES_TO_GO_ONLINE) await this.backOnline();
      else if (!this.offline) {
        await this.refreshWhileOnline().catch((e) => this.d.log.warn(`Offline snapshot refresh failed: ${(e as Error).message}`));
        await this.sendBills().catch((e) => this.d.log.warn(`Sending offline bills failed: ${(e as Error).message}`));
      }
      return;
    }
    this.successes = 0;
    this.failures++;
    if (!this.offline && this.failures >= FAILURES_TO_GO_OFFLINE) await this.goOffline();
  }

  async goOffline(): Promise<void> {
    if (this.offline) return;
    if (!this.enabled || !this.engineOrigin) {
      this.d.notify("No internet. Offline billing is not set up on this counter (the Owner turns it on under Print stations, and the counter must have been online once since).");
      return;
    }
    const person = this.d.loadPerson();
    if (!person) {
      this.d.notify("No internet. Offline billing needs someone signed in on this counter before the internet dropped.");
      return;
    }
    const since = this.now();
    this.offlineSince = since.toISOString();
    const billUntil = businessDayEnd(since, this.dayRule.timeZone, this.dayRule.startsAt).toISOString();
    this.d.writeState({ offlineSince: this.offlineSince, billUntil });
    const session = (await this.d.engine({ action: "session", userId: person.userId })) as { token: string; expiresAt: string };
    this.offline = true;
    this.d.log.warn(`Internet lost: offline billing as ${person.name} until ${billUntil}`);
    await this.d.switchToLocal(this.engineOrigin, session);
    this.d.notify(`Offline billing: bills are saved on this counter and sent when the internet is back. Signed in as ${person.name}.`);
  }

  /** Internet is back: send the bills, then go back to the cloud screen. */
  async backOnline(): Promise<void> {
    const left = await this.sendBills();
    if (left.pending > 0 && !left.halted) return; // still sending (e.g. a retry); stay on offline billing a little longer
    this.offline = false;
    this.offlineSince = left.pending > 0 ? this.offlineSince : null;
    if (left.pending === 0) this.d.writeState({ offlineSince: null, billUntil: null });
    await this.d.switchToCloud();
    this.d.notify(left.pending === 0 ? "Back online: all offline bills were sent." : "Back online: billing continues online. Some offline bills are waiting for the Owner (see the notice above).");
  }

  /** Send what the engine has, in its order. Returns what is left. */
  async sendBills(): Promise<{ pending: number; halted: OutboxAnswer["halted"] }> {
    if (!this.engineOrigin || this.syncing) return { pending: 0, halted: null };
    this.syncing = true;
    try {
      for (let round = 0; round < 20; round++) {
        const box = (await this.d.engine({ action: "outbox" })) as OutboxAnswer;
        if (!box.items.length) {
          if (box.halted && this.lastHalt !== box.halted.opId) {
            this.lastHalt = box.halted.opId;
            this.d.notify(`Offline bill ${box.halted.invoiceNumber} was refused by RESTORA cloud: ${box.halted.error}. The bills after it wait. The Owner can fix it or record that number as cancelled under Print stations.`);
          }
          await this.reportStatus(box.pending);
          return { pending: box.pending, halted: box.halted };
        }
        for (const it of box.items) {
          const outcome = await this.sendOne(it.payload);
          await this.d.engine({ action: "result", opId: it.opId, ...outcome });
          if (outcome.outcome === "RETRY") {
            await this.reportStatus(box.pending);
            return { pending: box.pending, halted: null };
          }
          // A refusal halts the paid bills after it: ask the engine again instead of sending the rest of this batch.
          if (outcome.outcome === "CONFLICT") break;
        }
      }
      const box = (await this.d.engine({ action: "outbox" })) as OutboxAnswer;
      return { pending: box.pending, halted: box.halted };
    } finally {
      this.syncing = false;
    }
  }

  private async sendOne(payload: unknown): Promise<{ outcome: "APPLIED" | "ALREADY" | "CONFLICT" | "RETRY"; cloudOrderId?: string; error?: string }> {
    try {
      const r = await this.fetch(`${this.d.cloudOrigin}/api/desktop/offline-orders`, {
        method: "POST", headers: { authorization: `Bearer ${this.d.stationToken}`, "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30_000),
      });
      const json = (await r.json().catch(() => null)) as { ok?: boolean; data?: { outcome: "APPLIED" | "ALREADY"; orderId: string }; error?: { message?: string } } | null;
      if (r.ok && json?.ok && json.data) return { outcome: json.data.outcome, cloudOrderId: json.data.orderId };
      if (r.status === 409 || r.status === 422) return { outcome: "CONFLICT", error: json?.error?.message ?? `refused (${r.status})` };
      return { outcome: "RETRY", error: `answered ${r.status}` };
    } catch (e) {
      return { outcome: "RETRY", error: (e as Error).message };
    }
  }

  /** Tell the cloud how many bills this counter still holds (the day close reads it). */
  async reportStatus(pending?: number): Promise<void> {
    if (!this.enabled) return;
    const n = pending ?? ((await this.d.engine({ action: "pending" })) as { pending: number }).pending;
    await this.fetch(`${this.d.cloudOrigin}/api/desktop/offline-status`, {
      method: "POST", headers: { authorization: `Bearer ${this.d.stationToken}`, "content-type": "application/json" },
      body: JSON.stringify({ pending: n, offlineSince: n > 0 ? this.offlineSince ?? this.now().toISOString() : null }), signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
  }

  /** For the update button: an update must not start while offline bills are on this counter. */
  async pendingBills(): Promise<number> {
    if (!this.engineOrigin) return 0;
    return ((await this.d.engine({ action: "pending" }).catch(() => ({ pending: 0 }))) as { pending: number }).pending;
  }
}
