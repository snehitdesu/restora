/**
 * Shared QR cart (roadmap G-18): guests at one table fill one cart from their own phones, by a link one of them shares.
 *
 *  - Reached only with the table's QR token AND the cart's own code (128 random bits); the restaurant, outlet and table
 *    always come from the token's database row, never from the request. Another table's token never opens it.
 *  - Dishes only (the same line shape as the guest cart): no names, numbers or payments. Lines are priced when the order
 *    is placed, exactly like a single phone's cart.
 *  - Every change carries the version it was made on; a phone that is behind is told to read the cart again (409), so
 *    two guests never silently overwrite each other.
 *  - Ordering marks the cart ORDERED inside the order's own transaction (guestOrdering.placeGuestOrder), so one shared
 *    cart becomes at most one order. A cart ends SHARED_CART_TTL_MS after it was started.
 */
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/server/db/scope";
import { guestItem, resolveTable, SHARED_CART_CODE } from "@/server/services/guestOrdering";

export const SHARED_CART_TTL_MS = 3 * 3600_000;
export const SHARED_CART_MAX_LINES = 30;
/** An ended cart is kept this long (a phone that comes back reads "ended", not "not found"), then housekeeping deletes it. */
export const SHARED_CART_KEEP_MS = 24 * 3600_000;
const ENDED = "This shared cart has ended. Start a new one from your cart.";
const itemsSchema = z.array(guestItem).max(SHARED_CART_MAX_LINES, `A shared cart holds at most ${SHARED_CART_MAX_LINES} lines`);

export type SharedCartLine = z.infer<typeof guestItem>;
export type SharedCartView = { code: string; items: SharedCartLine[]; version: number; status: string; expiresAt: string };
type Row = { code: string; items: string; version: number; status: string; expiresAt: Date };

function view(c: Row): SharedCartView {
  let items: SharedCartLine[] = [];
  try {
    const parsed = itemsSchema.safeParse(JSON.parse(c.items));
    if (parsed.success) items = parsed.data;
  } catch {
    items = [];
  }
  return { code: c.code, items, version: c.version, status: c.status, expiresAt: c.expiresAt.toISOString() };
}

async function load(db: PrismaClient, token: string, code: unknown) {
  if (typeof code !== "string" || !SHARED_CART_CODE.test(code)) throw new NotFoundError(ENDED);
  const t = await resolveTable(token, db);
  const c = await db.sharedCart.findFirst({ where: { code, organizationId: t.ctx.organizationId, outletId: t.outlet.id, tableId: t.table?.id ?? null } });
  if (!c || c.expiresAt.getTime() <= Date.now()) throw new NotFoundError(ENDED);
  return { t, c };
}

/** Start a shared cart from this phone's cart (it may be empty). */
export async function createSharedCart(token: string, input: unknown, db: PrismaClient = prisma): Promise<SharedCartView> {
  const data = z.object({ items: itemsSchema }).strict().parse(input);
  const t = await resolveTable(token, db);
  // Carts that ended more than a day ago at this outlet are no longer needed by anyone (housekeeping also removes them).
  await db.sharedCart.deleteMany({ where: { organizationId: t.ctx.organizationId, outletId: t.outlet.id, expiresAt: { lt: new Date(Date.now() - SHARED_CART_KEEP_MS) } } });
  const c = await db.sharedCart.create({
    data: { organizationId: t.ctx.organizationId, outletId: t.outlet.id, tableId: t.table?.id ?? null, code: randomBytes(16).toString("base64url"), items: JSON.stringify(data.items), expiresAt: new Date(Date.now() + SHARED_CART_TTL_MS) },
  });
  return view(c);
}

export async function getSharedCart(token: string, code: unknown, db: PrismaClient = prisma): Promise<SharedCartView> {
  return view((await load(db, token, code)).c);
}

/** Replace the cart's lines, made on `version`; a phone that is behind gets 409 and reads the cart again. */
export async function updateSharedCart(token: string, code: unknown, input: unknown, db: PrismaClient = prisma): Promise<SharedCartView> {
  const data = z.object({ version: z.number().int().min(0), items: itemsSchema }).strict().parse(input);
  const { c } = await load(db, token, code);
  if (c.status !== "OPEN") throw new ValidationError("This cart was already ordered. Start a new one for more.");
  const moved = await db.sharedCart.updateMany({ where: { id: c.id, organizationId: c.organizationId, version: data.version, status: "OPEN" }, data: { items: JSON.stringify(data.items), version: { increment: 1 } } });
  if (moved.count !== 1) throw new ConflictError("Someone at your table changed the cart just now. It has been refreshed: please check it and try again.");
  return view(await db.sharedCart.findFirstOrThrow({ where: { id: c.id, organizationId: c.organizationId } }));
}

/** Housekeeping (worker): every restaurant's shared carts that ended more than SHARED_CART_KEEP_MS ago. */
export async function purgeSharedCarts(db: PrismaClient = prisma, now = new Date()): Promise<number> {
  // tenant-scope: housekeeping deletes every restaurant's long-ended carts; nothing is read or returned
  return (await db.sharedCart.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - SHARED_CART_KEEP_MS) } } })).count;
}
