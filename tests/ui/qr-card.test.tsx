// @vitest-environment jsdom
/**
 * Roadmap G-29: the branded QR card. It prints at its real size (millimetres), keeps the code black on white with the
 * restaurant's name on the chosen band, escapes and shortens what it prints, and the designer previews exactly what it
 * downloads.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QR_CARD_COLOURS, qrCardSvg, qrSvgPath } from "@/lib/qrSvg";
import { QrCardDesigner } from "@/features/backoffice/tables";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/tables" }));
const URL_ = "https://restora-app.antideploy.app/t/abc123";
const readBlob = (b: Blob) => new Promise<string>((resolve) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(b); });

describe("the printed card", () => {
  it("prints at its real size with the code black on white and the name on the band", () => {
    const tent = qrCardSvg({ url: URL_, restaurant: "Coders' Cafe", label: "Table T4", colour: "navy" });
    expect(tent).toMatch(/^<svg [^>]*viewBox="0 0 105 148" width="105mm" height="148mm"/);
    expect(tent).toContain(`fill="${QR_CARD_COLOURS.navy.hex}"`);
    expect(tent).toContain(`<path d="${qrSvgPath(URL_).d}" fill="#000000"/>`);
    expect(tent).toContain(">Coders&#39; Cafe</text>");
    expect(tent).toContain(">Table T4</text>");
    expect(tent).toContain(">Scan to see the menu and order</text>");
    expect(qrCardSvg({ url: URL_, restaurant: "X", label: "Any table", size: "sticker" })).toMatch(/viewBox="0 0 80 80" width="80mm" height="80mm"/);
  });

  it("escapes what it prints, shortens what does not fit, and falls back to the first colour", () => {
    const svg = qrCardSvg({ url: URL_, restaurant: "A <b>&</b> " + "very ".repeat(20) + "long name", label: "T1", line: "<script>", colour: "nope" as never });
    expect(svg).not.toContain("<b>");
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toMatch(/…<\/text>/);
    expect(svg).toContain(`fill="${QR_CARD_COLOURS.espresso.hex}"`);
  });
});

describe("the card designer", () => {
  const created: Blob[] = [];
  beforeEach(() => {
    created.length = 0;
    vi.stubGlobal("URL", Object.assign(globalThis.URL, { createObjectURL: (b: Blob) => { created.push(b); return "blob:x"; }, revokeObjectURL: () => undefined }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("previews the card, follows the chosen colour and size, and downloads exactly that", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    render(<QrCardDesigner url={URL_} restaurant="Coders Cafe" label="Table T4" filename="table-T4-card.svg" />);
    const preview = screen.getByRole("img", { name: "Preview of the printed card for Table T4" });
    expect(decodeURIComponent(preview.getAttribute("src")!)).toContain(QR_CARD_COLOURS.espresso.hex);
    await userEvent.click(screen.getByLabelText("Forest"));
    await userEvent.selectOptions(screen.getByLabelText("Size"), "sticker");
    const svg = decodeURIComponent(screen.getByRole("img", { name: /Preview/ }).getAttribute("src")!.replace(/^data:image\/svg\+xml;charset=utf-8,/, ""));
    expect(svg).toContain(QR_CARD_COLOURS.forest.hex);
    expect(svg).toContain('width="80mm"');
    await userEvent.click(screen.getByRole("button", { name: "Download card to print (SVG)" }));
    expect(click).toHaveBeenCalled();
    expect(await readBlob(created[0])).toBe(svg);
    click.mockRestore();
  });
});
