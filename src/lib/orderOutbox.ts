/**
 * The captain's saved-order queue. When the connection is down (or drops while sending), the order is kept on this
 * device with the same idempotency key it was first tried with, and is sent by itself when the connection returns.
 * Because the key is reused, an order that did reach the server before the connection dropped is never created twice.
 *
 * Only the device's own storage is used; nothing here talks to the network (the caller passes the sender in).
 * Rules: at most MAX_ENTRIES saved orders; an entry older than MAX_AGE_MS is dropped (the table has long moved on);
 * an order the server REFUSES (not a network failure) is kept and marked failed so the captain sees it, never retried
 * in a loop; entries are sent oldest first and sending stops at the first network failure.
 */
export type QueuedOrder = {
  /** Idempotency key: the same key the first attempt used when there was one. */
  key: string;
  outletId: string;
  tableId: string;
  tableCode: string;
  /** Existing order to add a round to, or null to open a new order for the table. */
  orderId: string | null;
  covers: number;
  lines: unknown[];
  createdAt: number;
  /** Set when the server refused it: the order is NOT sent again until the captain acts. */
  error?: string;
};

export type SendOutcome = { kind: "ok" } | { kind: "network" } | { kind: "rejected"; message: string };

export const OUTBOX_STORAGE_KEY = "restora.captain.outbox.v1";
export const MAX_ENTRIES = 20;
export const MAX_AGE_MS = 12 * 60 * 60 * 1000;

type StorageLike = Pick<Storage, "getItem" | "setItem">;
const defaultStorage = (): StorageLike | null => (typeof localStorage === "undefined" ? null : localStorage);

function valid(e: unknown): e is QueuedOrder {
  if (!e || typeof e !== "object") return false;
  const o = e as Record<string, unknown>;
  return typeof o.key === "string" && o.key.length > 0 && typeof o.outletId === "string" && typeof o.tableId === "string" && typeof o.tableCode === "string"
    && (o.orderId === null || typeof o.orderId === "string") && typeof o.covers === "number" && Array.isArray(o.lines) && o.lines.length > 0 && typeof o.createdAt === "number";
}

function readAll(storage: StorageLike | null, now: number): QueuedOrder[] {
  if (!storage) return [];
  try {
    const raw = JSON.parse(storage.getItem(OUTBOX_STORAGE_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter(valid).filter((e) => now - e.createdAt <= MAX_AGE_MS) : [];
  } catch {
    return [];
  }
}

function writeAll(storage: StorageLike | null, entries: QueuedOrder[]): boolean {
  if (!storage) return false;
  try {
    storage.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(entries));
    return true;
  } catch {
    return false; // storage full or blocked: the caller keeps the order on screen
  }
}

/** Saved orders for one outlet, oldest first. */
export function readOutbox(outletId: string, storage: StorageLike | null = defaultStorage(), now = Date.now()): QueuedOrder[] {
  return readAll(storage, now).filter((e) => e.outletId === outletId).sort((a, b) => a.createdAt - b.createdAt);
}

/** Save an order. Returns false (and saves nothing) when the queue is full or storage is unavailable. A key already saved is not added twice. */
export function addToOutbox(entry: Omit<QueuedOrder, "createdAt" | "error">, storage: StorageLike | null = defaultStorage(), now = Date.now()): boolean {
  const all = readAll(storage, now);
  if (all.some((e) => e.key === entry.key)) return true;
  if (all.length >= MAX_ENTRIES) return false;
  return writeAll(storage, [...all, { ...entry, createdAt: now }]);
}

export function removeFromOutbox(key: string, storage: StorageLike | null = defaultStorage(), now = Date.now()): void {
  writeAll(storage, readAll(storage, now).filter((e) => e.key !== key));
}

function markFailed(key: string, message: string, storage: StorageLike | null, now: number): void {
  writeAll(storage, readAll(storage, now).map((e) => (e.key === key ? { ...e, error: message } : e)));
}

/**
 * Send every waiting order for the outlet, oldest first. Stops at the first network failure (the rest wait for the next
 * try). A refused order is marked failed and skipped. Returns how many were sent and how many were refused.
 */
export async function flushOutbox(
  outletId: string,
  send: (e: QueuedOrder) => Promise<SendOutcome>,
  storage: StorageLike | null = defaultStorage(),
  now: () => number = Date.now,
): Promise<{ sent: number; refused: number; stoppedOnNetwork: boolean }> {
  let sent = 0;
  let refused = 0;
  for (const e of readOutbox(outletId, storage, now()).filter((x) => !x.error)) {
    const r = await send(e);
    if (r.kind === "network") return { sent, refused, stoppedOnNetwork: true };
    if (r.kind === "ok") {
      removeFromOutbox(e.key, storage, now());
      sent++;
    } else {
      markFailed(e.key, r.message, storage, now());
      refused++;
    }
  }
  return { sent, refused, stoppedOnNetwork: false };
}
