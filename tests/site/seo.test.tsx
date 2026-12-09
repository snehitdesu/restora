/**
 * Search-engine basics of the public website (2026-12-01): Google indexed nothing because every canonical link, the
 * sitemap and robots.txt named restora-download.antideploy.app, an address that serves nothing (404). The build's
 * default address is now the one that serves the site, every site page names its own canonical address, and the
 * structured data states only what the pages show.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { JsonLd } from "@/site/components/JsonLd";
import { FOOTER, SITE_EMAIL, SITE_URL } from "@/site/config";
import { absoluteUrl, breadcrumbTrail, breadcrumbs, homeStructuredData } from "@/site/structuredData";
import { Breadcrumbs } from "@/site/components/Breadcrumbs";
import robots from "@/app/robots";
import { GET as llmsRoute } from "@/app/llms.txt/route";
import { llmsFull, llmsIndex } from "@/site/llms";
import { MODULES } from "@/site/content";
import sitemap from "@/app/sitemap";
import { pageMetadata } from "@/site/metadata";
import { BREADCRUMB_LABELS, INDEXABLE_PAGES, PAGES, type SitePage } from "@/site/pages";

const nav = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path }));

const root = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

describe("the address search engines are given", () => {
  it("the image build's default public address is the one that serves the site, never the retired one", () => {
    const arg = read("Dockerfile").match(/^ARG NEXT_PUBLIC_SITE_URL=(\S+)$/m)?.[1];
    expect(arg).toBe("https://restora-app.antideploy.app");
    expect(read("Dockerfile")).not.toMatch(/^ARG NEXT_PUBLIC_SITE_URL=https:\/\/restora-download/m);
  });

  it("every site page names its own canonical address; the layout names none (that would point every page at one)", () => {
    const pages = walk(path.join(root, "src", "app", "(site)")).filter((f) => f.endsWith("page.tsx"));
    expect(pages.length).toBeGreaterThan(8);
    // Either its own alternates.canonical, or pageMetadata (src/site/metadata.ts), which always sets it from the page's path.
    const missing = pages.filter((f) => !/alternates:\s*\{\s*canonical:|pageMetadata\(/.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(root, f));
    expect(missing).toEqual([]);
    expect(read("src/app/(site)/page.tsx")).toMatch(/pageMetadata\(PAGES\.home\)/);
    expect(pageMetadata(PAGES.home).alternates?.canonical).toBe("/");
    expect(read("src/app/(site)/layout.tsx")).not.toMatch(/canonical/);
  });
});

describe("titles, descriptions and the sitemap (one list: src/site/pages.ts)", () => {
  const fullTitle = (p: SitePage) => (p.absoluteTitle ? p.title : `${p.title} | RESTORA`);

  it("every indexable page has a unique title of at most 60 characters and a unique description of 130 to 160", () => {
    const short = INDEXABLE_PAGES.filter((p) => fullTitle(p).length > 60).map((p) => `${p.path}: ${fullTitle(p).length}`);
    const badDesc = INDEXABLE_PAGES.filter((p) => p.description.length < 130 || p.description.length > 160).map((p) => `${p.path}: ${p.description.length}`);
    expect(short).toEqual([]);
    expect(badDesc).toEqual([]);
    expect(new Set(INDEXABLE_PAGES.map(fullTitle)).size).toBe(INDEXABLE_PAGES.length);
    expect(new Set(INDEXABLE_PAGES.map((p) => p.description)).size).toBe(INDEXABLE_PAGES.length);
  });

  it("each page's metadata has its own canonical, share URL and share image", () => {
    for (const p of INDEXABLE_PAGES) {
      const m = pageMetadata(p);
      expect(m.alternates?.canonical, p.path).toBe(p.path);
      const og = m.openGraph as { url?: string; images?: unknown[] };
      expect(og.url, p.path).toBe(p.path);
      expect(og.images?.length, p.path).toBe(1);
    }
  });

  it("the sitemap lists exactly the indexable pages, as absolute addresses; never the draft legal pages or the app", () => {
    const urls = sitemap().map((e) => e.url);
    expect(urls).toEqual(INDEXABLE_PAGES.map((p) => absoluteUrl(p.path)));
    expect(urls.every((u) => u.startsWith(SITE_URL))).toBe(true);
    expect(urls.some((u) => /\/(privacy|terms|login|dashboard|api)\b/.test(u))).toBe(false);
  });
});

describe("robots.txt", () => {
  it("AI crawlers are named and kept out of the same private paths as every other crawler (their own group ignores *)", () => {
    const r = robots();
    const rules = (Array.isArray(r.rules) ? r.rules : [r.rules]) as Array<{ userAgent?: string | string[]; allow?: string | string[]; disallow?: string | string[] }>;
    const all = rules.find((x) => x.userAgent === "*");
    const ai = rules.find((x) => Array.isArray(x.userAgent) && x.userAgent.includes("GPTBot"));
    expect(all?.allow).toBe("/");
    expect(ai?.userAgent).toEqual(expect.arrayContaining(["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "PerplexityBot", "Google-Extended"]));
    expect(ai?.disallow).toEqual(all?.disallow);
    expect(all?.disallow).toEqual(expect.arrayContaining(["/api/", "/login", "/dashboard"]));
    expect(all?.disallow).not.toContain("/");
    expect(r.sitemap).toBe(`${SITE_URL}/sitemap.xml`);
  });
});

describe("structured data", () => {
  it("the home page describes the organisation, the site and the product, with no invented ratings, reviews or prices", () => {
    const data = homeStructuredData();
    expect(data.map((d) => d["@type"])).toEqual(["Organization", "WebSite", "SoftwareApplication"]);
    const text = JSON.stringify(data);
    expect(text).not.toMatch(/aggregateRating|"review|"offers|"price|FAQPage/);
    for (const d of data) expect(String(d.url)).toBe(SITE_URL);
  });

  it("breadcrumbs number their steps from 1 and use absolute addresses", () => {
    const b = breadcrumbs([{ name: "Home", path: "/" }, { name: "Product", path: "/product" }, { name: "POS", path: "/product/pos" }]);
    expect(b["@type"]).toBe("BreadcrumbList");
    const items = b.itemListElement as Array<{ position: number; item: string }>;
    expect(items.map((i) => i.position)).toEqual([1, 2, 3]);
    expect(items.map((i) => i.item)).toEqual([SITE_URL, `${SITE_URL}/product`, `${SITE_URL}/product/pos`]);
    expect(absoluteUrl("/")).toBe(SITE_URL);
  });

  it("the JSON-LD block cannot be closed by text inside it", () => {
    const html = renderToStaticMarkup(<JsonLd data={{ name: "</script><script>alert(1)</script>" }} />);
    expect(html.startsWith('<script type="application/ld+json">')).toBe(true);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(JSON.parse(html.replace(/^<script[^>]*>|<\/script>$/g, "")).name).toBe("</script><script>alert(1)</script>");
  });
});

describe("breadcrumbs", () => {
  it("the trail runs from Home down through every labelled step; none on the home page or an unknown page", () => {
    expect(breadcrumbTrail("/product/pos", BREADCRUMB_LABELS)).toEqual([{ name: "Home", path: "/" }, { name: "Product", path: "/product" }, { name: "POS", path: "/product/pos" }]);
    expect(breadcrumbTrail("/resources/release-notes/", BREADCRUMB_LABELS)?.map((c) => c.name)).toEqual(["Home", "Resources", "Release notes"]);
    expect(breadcrumbTrail("/privacy", BREADCRUMB_LABELS)?.map((c) => c.name)).toEqual(["Home", "Privacy Policy"]);
    expect(breadcrumbTrail("/", BREADCRUMB_LABELS)).toBeNull();
    expect(breadcrumbTrail("/product/not-a-module", BREADCRUMB_LABELS)).toBeNull();
    for (const p of INDEXABLE_PAGES.filter((x) => x.path !== "/")) expect(breadcrumbTrail(p.path, BREADCRUMB_LABELS), p.path).not.toBeNull();
  });

  it("the visible trail and its BreadcrumbList data show the same steps; only earlier steps are links", () => {
    nav.path = "/product/kitchen";
    const html = renderToStaticMarkup(<Breadcrumbs labels={BREADCRUMB_LABELS} />);
    expect(html).toContain('aria-label="Breadcrumb"');
    expect(html).toContain('<a href="/">Home</a>');
    expect(html).toContain('<a href="/product">Product</a>');
    expect(html).toContain('<span aria-current="page">Kitchen</span>');
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]*)<\/script>/)![1]);
    expect(data.itemListElement.map((i: { name: string }) => i.name)).toEqual(["Home", "Product", "Kitchen"]);
    nav.path = "/";
    expect(renderToStaticMarkup(<Breadcrumbs labels={BREADCRUMB_LABELS} />)).toBe("");
  });
});

describe("about and contact", () => {
  it("name the people who run RESTORA and the public email, and are linked from the footer of every page", () => {
    const about = read("src/app/(site)/about/page.tsx");
    expect(about).toContain("Snehit and Prashanth");
    expect(about).toContain("mailto:${SITE_EMAIL}");
    expect(read("src/app/(site)/contact/page.tsx")).toContain("mailto:${SITE_EMAIL}");
    expect(SITE_EMAIL).toBe("restoramain@gmail.com");
    const footer = FOOTER.flatMap((c) => c.links.map((l) => l.href));
    expect(footer).toEqual(expect.arrayContaining(["/about", "/contact"]));
    expect(INDEXABLE_PAGES.map((p) => p.path)).toEqual(expect.arrayContaining(["/about", "/contact"]));
    expect(homeStructuredData()[0].email).toBe(SITE_EMAIL);
  });
});

describe("llms.txt", () => {
  it("lists every indexable page with its address, and llms-full.txt every module and capability, from the same data", async () => {
    const index = llmsIndex();
    for (const p of INDEXABLE_PAGES) expect(index, p.path).toContain(`(${absoluteUrl(p.path)})`);
    expect(index.startsWith("# RESTORA")).toBe(true);
    const full = llmsFull();
    for (const m of MODULES) {
      expect(full).toContain(`### ${m.name}`);
      for (const c of m.capabilities) expect(full).toContain(`- ${c.title}: `);
    }
    expect(full).not.toMatch(/restora-download/);
    expect(full).toContain(`${SITE_URL}/product/pos`);
    const res = await llmsRoute();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe(index);
  });
});

describe("Google Search Console", () => {
  // One file per Google account that verified the property: google72b82... (the first owner's account) and googlee584...
  // (restoramain@gmail.com, 2026-12-01). Removing a file unverifies that account.
  const FILES = ["google72b82ea798a03e28.html", "googlee584a07c49347d69.html"];

  it("each ownership file Google asked for is served from the site root, and stays (removing it unverifies that owner)", () => {
    const r = robots();
    const rules = (Array.isArray(r.rules) ? r.rules : [r.rules]) as Array<{ disallow?: string | string[] }>;
    for (const f of FILES) {
      expect(read(`public/${f}`).trim()).toBe(`google-site-verification: ${f}`);
      for (const x of rules) expect([x.disallow].flat().some((d) => d && `/${f}`.startsWith(d))).toBe(false);
    }
  });
});
