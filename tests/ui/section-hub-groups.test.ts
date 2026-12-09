/**
 * UX plan §1.1 / §6: the Stock and Buying landing pages group their pages by task, Stock with its three everyday jobs
 * first. Every page of those sections is named by a group (a new page that is not lands under "More", never hidden);
 * a person only sees the pages and jobs they can open.
 */
import { describe, it, expect } from "vitest";
import { EVERYDAY_JOBS, TASK_GROUPS, groupPages } from "@/features/hub/SectionHub";
import { NAV_ITEMS as NAV, type NavItem } from "@/lib/nav";

const section = (name: string) => NAV.filter((i) => i.section === name);

describe("task groups on the Stock and Buying pages", () => {
  it("every Stock and Buying page is in exactly one group", () => {
    for (const [slug, name] of [["stock", "Stock"], ["buying", "Buying"]] as const) {
      const named = TASK_GROUPS[slug].flatMap((g) => g.hrefs);
      expect(new Set(named).size, `${slug}: a page named twice`).toBe(named.length);
      expect(section(name).map((i) => i.href).filter((h) => !named.includes(h)), `${slug}: pages in no group`).toEqual([]);
    }
  });

  it("groups keep their order, drop pages the person cannot open, and put unnamed pages under More", () => {
    const pages = section("Stock").filter((p) => p.href !== "/inventory/variance");
    const extra: NavItem = { ...pages[0], href: "/inventory/new-thing", label: "New thing" };
    const groups = groupPages("stock", [...pages, extra])!;
    expect(groups.map((g) => g.title)).toEqual(["Count and check", "Move and make", "Waste and expiry", "Set up", "More"]);
    expect(groups[0].pages.map((p) => p.href)).toEqual(["/inventory", "/inventory/counts"]);
    expect(groups.at(-1)!.pages.map((p) => p.href)).toEqual(["/inventory/new-thing"]);
    expect(groupPages("menu", pages)).toBeNull();
  });

  it("the everyday jobs are real pages", () => {
    const hrefs = new Set(NAV.map((i) => i.href));
    expect(EVERYDAY_JOBS.stock.map((j) => j.label)).toEqual(["Receive a delivery", "Count stock", "Record wastage"]);
    for (const j of EVERYDAY_JOBS.stock) expect(hrefs.has(j.href), j.href).toBe(true);
  });
});
