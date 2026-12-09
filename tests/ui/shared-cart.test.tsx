// @vitest-environment jsdom
/**
 * Roadmap G-18 on the guest's phone: share the cart, join from a link, send this phone's changes (on the version it
 * read), take the others' cart when this phone is behind, and end when someone at the table orders it.
 */
import "@testing-library/jest-dom/vitest";
import type { ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GuestCartScreen } from "@/features/guest/components/GuestCartScreen";
import { StorefrontOverlays } from "@/features/guest/components/Chrome";
import { StorefrontProvider, type GuestMenuData } from "@/features/guest/storefront";
import { markSubmissionPending, saveCart, saveSharedCode } from "@/features/guest/session";
import { fromSharedItems, mergeLines, shareLink, syncKey, toSharedItems } from "@/features/guest/sharedCart";
import { emptyCart, lineKey, type CartLine } from "@/features/pos/cart";

vi.mock("next/link", () => ({ default: ({ href, children, prefetch: _p, ...rest }: { href: string; children: ReactNode; prefetch?: boolean }) => <a href={href} {...rest}>{children}</a> }));

type Call = { url: string; method: string; body: any };
let calls: Call[] = [];
let handler: (c: Call) => { status?: number; data?: unknown; error?: { code: string; message: string } };
beforeEach(() => {
  calls = [];
  sessionStorage.clear();
  window.history.replaceState({}, "", "/t/tok-123456");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : undefined };
    calls.push(c);
    const r = handler(c);
    if (r.error) return new Response(JSON.stringify({ ok: false, error: r.error }), { status: r.status ?? 422 });
    return new Response(JSON.stringify({ ok: true, data: r.data }), { status: 200 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TOKEN = "tok-123456";
const CODE = "AbCdEfGhIjKlMnOpQrStUv";
const menuData = (): GuestMenuData => ({
  restaurant: { name: "Spice Route", outletName: "Central", address: null, phone: null, currency: "INR", hours: null },
  table: { code: "T4" },
  ordering: { open: true, message: null },
  payment: { online: true, testMode: true },
  menu: [
    { id: "i-dosa", name: "Masala Dosa", description: null, price: 120, effectivePrice: 120, taxPct: 5, station: "KITCHEN", isVeg: true, active: true, offered: true, soldOut: false, effectiveSoldOut: false, categoryId: "c1", category: { id: "c1", name: "Mains" }, variants: [], modifierGroups: [] },
    {
      id: "i-biryani", name: "Biryani", description: null, price: 300, effectivePrice: 300, taxPct: 5, station: "KITCHEN", isVeg: false, active: true, offered: true, soldOut: false, effectiveSoldOut: false, categoryId: "c1", category: { id: "c1", name: "Mains" },
      variants: [{ id: "v-large", name: "Large", priceDelta: 80, active: true }],
      modifierGroups: [{ group: { id: "g-spice", name: "Spice", minSelect: 1, maxSelect: 1, active: true, options: [{ id: "o-hot", name: "Hot", priceDelta: 0, active: true }, { id: "o-mild", name: "Mild", priceDelta: 0, active: true }] } }],
    },
  ] as never,
});
const dosaLine = (): CartLine => {
  const l = { menuItemId: "i-dosa", name: "Masala Dosa", modifierOptionIds: [], modifierLabels: [], unitPrice: 120, modifiersPerUnit: 0, taxPct: 5, qty: 1 };
  return { ...l, key: lineKey(l) };
};
const view = (over: Record<string, unknown> = {}) => ({ code: CODE, items: [{ menuItemId: "i-dosa", qty: 1 }], version: 0, status: "OPEN", expiresAt: "2026-12-09T12:00:00.000Z", ...over });
const store = () =>
  render(
    <StorefrontProvider token={TOKEN} initial={menuData()}>
      <GuestCartScreen />
      <StorefrontOverlays />
    </StorefrontProvider>,
  );
const quoteFails = { status: 503, error: { code: "Busy", message: "busy" } };
/** How the server spells items back: its own key order, an empty add-on list, notes trimmed. */
const serverShape = (items: Array<Record<string, unknown>>) =>
  items.map((i) => ({ qty: i.qty, menuItemId: i.menuItemId, ...(i.variantId ? { variantId: i.variantId } : {}), modifierOptionIds: (i.modifierOptionIds as string[] | undefined) ?? [], ...(typeof i.notes === "string" ? { notes: i.notes.trim() } : {}) }));
const cartPosts = () => calls.filter((c) => c.method === "POST" && c.url.endsWith(`/carts/${CODE}`));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("shared cart lines", () => {
  it("go to the server as dishes only and come back named and priced from this phone's menu", () => {
    const menu = menuData().menu;
    const items = [{ menuItemId: "i-biryani", variantId: "v-large", modifierOptionIds: ["o-hot", "o-gone"], qty: 2, notes: "less oil" }, { menuItemId: "i-gone", qty: 1 }, { menuItemId: "i-biryani", variantId: "v-gone", qty: 1 }];
    const lines = fromSharedItems(items, menu);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ name: "Biryani (Large)", unitPrice: 380, modifierOptionIds: ["o-hot"], modifierLabels: ["Spice: Hot"], qty: 2, notes: "less oil" });
    expect(toSharedItems(lines)).toEqual([{ menuItemId: "i-biryani", variantId: "v-large", modifierOptionIds: ["o-hot"], qty: 2, notes: "less oil" }]);
    expect(shareLink("https://r.example", "/t/tok", CODE)).toBe(`https://r.example/t/tok?cart=${CODE}`);
  });

  it("compare in this phone's own shape, and a joining phone's dishes add up within the limits", () => {
    const menu = menuData().menu;
    expect(syncKey(fromSharedItems(serverShape([{ menuItemId: "i-dosa", qty: 1 }]) as never, menu))).toBe(syncKey([dosaLine()]));
    const theirs = [{ ...dosaLine(), qty: 49 }];
    const biryani = fromSharedItems([{ menuItemId: "i-biryani", variantId: "v-large", qty: 1 }], menu);
    expect(mergeLines(theirs, [{ ...dosaLine(), qty: 3 }, ...biryani], 50, 30).map((l) => [l.name, l.qty])).toEqual([["Masala Dosa", 50], ["Biryani (Large)", 1]]);
    expect(mergeLines(theirs, biryani, 50, 1)).toHaveLength(1);
  });
});

describe("sharing on the cart page", () => {
  it("shares this phone's cart and shows the link to send", async () => {
    saveCart(TOKEN, { ...emptyCart("DINE_IN"), lines: [dosaLine()] });
    handler = (c) => (c.url.endsWith("/quote") ? quoteFails : c.url.endsWith("/carts") ? { data: view() } : { data: view() });
    store();
    await userEvent.click(await screen.findByRole("button", { name: "Share this cart with your table" }));
    const box = await screen.findByTestId("shared-cart");
    expect(box).toHaveTextContent(`/t/${TOKEN}?cart=${CODE}`);
    expect(within(box).getByRole("link", { name: "Send on WhatsApp" })).toHaveAttribute("href", expect.stringContaining("wa.me"));
    expect(calls.find((c) => c.url === `/api/qr/t/${TOKEN}/carts`)!.body).toEqual({ items: [{ menuItemId: "i-dosa", qty: 1 }] });
  });

  it("joins from a link, sends a change on the version it read, and takes the others' cart when behind", async () => {
    window.history.replaceState({}, "", `/t/${TOKEN}?cart=${CODE}`);
    let posts = 0;
    handler = (c) => {
      if (c.url.endsWith("/quote")) return quoteFails;
      if (c.method === "POST" && c.url.endsWith(`/carts/${CODE}`)) {
        posts++;
        return posts === 1 ? { data: view({ items: c.body.items, version: 1 }) } : { status: 409, error: { code: "Conflict", message: "changed" } };
      }
      // GET: first the joined cart, later the others' version 5.
      return { data: posts < 2 ? view() : view({ items: [{ menuItemId: "i-biryani", variantId: "v-large", modifierOptionIds: ["o-mild"], qty: 1 }], version: 5 }) };
    };
    store();
    expect(await screen.findByTestId("shared-cart")).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Increase Masala Dosa" }));
    await waitFor(() => expect(posts).toBe(1), { timeout: 2000 });
    const updates = () => calls.filter((c) => c.method === "POST" && c.url.endsWith(`/carts/${CODE}`));
    expect(updates()[0].body).toEqual({ version: 0, items: [{ menuItemId: "i-dosa", qty: 2 }] });
    await userEvent.click(screen.getByRole("button", { name: "Increase Masala Dosa" }));
    await waitFor(() => expect(posts).toBe(2), { timeout: 2000 });
    expect(updates()[1].body.version).toBe(1);
    // 409: the cart is read again and the others' version replaces this phone's.
    expect(await screen.findByText("Biryani (Large)", {}, { timeout: 2000 })).toBeInTheDocument();
  });

  it("a cart this phone was in, ordered by someone else, ends here and empties this phone's copy", async () => {
    saveCart(TOKEN, { ...emptyCart("DINE_IN"), lines: [dosaLine()] });
    saveSharedCode(TOKEN, CODE);
    handler = (c) => (c.url.endsWith("/quote") ? quoteFails : { data: view({ status: "ORDERED" }) });
    store();
    expect(await screen.findByText("Someone at your table placed this order")).toBeInTheDocument();
    expect(screen.queryByTestId("shared-cart")).toBeNull();
    expect(screen.queryByText("Masala Dosa")).toBeNull();
  });

  it("a cart this phone itself is ordering ends quietly: no 'someone at your table', and the cart stays for the checkout", async () => {
    saveCart(TOKEN, { ...emptyCart("DINE_IN"), lines: [dosaLine()] });
    saveSharedCode(TOKEN, CODE);
    markSubmissionPending(TOKEN, { fingerprint: "f", key: "k", body: { sharedCartCode: CODE } });
    handler = (c) => (c.url.endsWith("/quote") ? quoteFails : { data: view({ status: "ORDERED" }) });
    store();
    await waitFor(() => expect(calls.some((c) => c.method === "GET" && c.url.endsWith(`/carts/${CODE}`))).toBe(true));
    await pause(300);
    expect(screen.queryByText("Someone at your table placed this order")).toBeNull();
    expect(screen.queryByTestId("shared-cart")).toBeNull();
    expect(screen.getByText("Masala Dosa")).toBeInTheDocument();
  });

  it("a fresh link to a cart that was already ordered leaves this phone's own cart alone", async () => {
    saveCart(TOKEN, { ...emptyCart("DINE_IN"), lines: [dosaLine()] });
    window.history.replaceState({}, "", `/t/${TOKEN}?cart=${CODE}`);
    handler = (c) => (c.url.endsWith("/quote") ? quoteFails : { data: view({ status: "ORDERED" }) });
    store();
    expect(await screen.findByText("That shared cart was already ordered. Your own cart is unchanged.")).toBeInTheDocument();
    expect(screen.queryByTestId("shared-cart")).toBeNull();
    expect(screen.getByText("Masala Dosa")).toBeInTheDocument();
  });

  it("joining from a link brings this phone's own dishes into the shared cart, sent on the version it read", async () => {
    saveCart(TOKEN, { ...emptyCart("DINE_IN"), lines: [dosaLine()] });
    window.history.replaceState({}, "", `/t/${TOKEN}?cart=${CODE}`);
    handler = (c) => {
      if (c.url.endsWith("/quote")) return quoteFails;
      if (c.method === "POST") return { data: view({ items: serverShape(c.body.items), version: 8 }) };
      return { data: view({ items: serverShape([{ menuItemId: "i-biryani", variantId: "v-large", modifierOptionIds: ["o-hot"], qty: 1 }]), version: 7 }) };
    };
    store();
    expect(await screen.findByText("Your dishes were added to your table's shared cart")).toBeInTheDocument();
    await waitFor(() => expect(cartPosts()).toHaveLength(1), { timeout: 2000 });
    expect(cartPosts()[0].body).toEqual({ version: 7, items: [{ menuItemId: "i-biryani", variantId: "v-large", modifierOptionIds: ["o-hot"], qty: 1 }, { menuItemId: "i-dosa", qty: 1 }] });
    expect(screen.getByText("Biryani (Large)")).toBeInTheDocument();
    expect(screen.getByText("Masala Dosa")).toBeInTheDocument();
  });

  it("a server that spells the dishes its own way causes no resend loop, and the others' changes still arrive by the poll", async () => {
    saveSharedCode(TOKEN, CODE);
    let version = 3;
    let items = serverShape([{ menuItemId: "i-dosa", qty: 1, notes: "less oil " }]);
    handler = (c) => {
      if (c.url.endsWith("/quote")) return quoteFails;
      if (c.method === "POST") {
        if (c.body.version !== version) return { status: 409, error: { code: "Conflict", message: "changed" } };
        items = serverShape(c.body.items);
        version++;
      }
      return { data: view({ items, version }) };
    };
    store();
    expect(await screen.findByTestId("shared-cart")).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Increase Masala Dosa" }));
    await pause(1500);
    expect(cartPosts()).toHaveLength(1);
    expect(cartPosts()[0].body).toEqual({ version: 3, items: [{ menuItemId: "i-dosa", qty: 2, notes: "less oil" }] });
    // Another phone adds a dish: this phone takes it on its next read, and sends nothing back.
    items = serverShape([...items, { menuItemId: "i-biryani", variantId: "v-large", modifierOptionIds: ["o-mild"], qty: 1 }]);
    version++;
    expect(await screen.findByText("Biryani (Large)", {}, { timeout: 9000 })).toBeInTheDocument();
    await pause(800);
    expect(cartPosts()).toHaveLength(1);
  }, 20_000);
});
