/**
 * Every indexable page of the public website in one list: its search title, search description and breadcrumb label.
 * The page metadata (src/site/metadata.ts), the sitemap, the breadcrumb trail and llms.txt all read it, so a page cannot
 * be listed in one and missing from another. Descriptions state only what the page itself says (130 to 160 characters,
 * tests/site/seo.test.tsx). The draft legal pages are not indexed (they still carry placeholders) and are not listed.
 */
import { MODULES, type Module } from "@/site/content";
import { release } from "@/site/release";

export type SitePage = {
  path: string;
  /** The search title, keyword first. The brand is appended unless absoluteTitle (when the title already names it). */
  title: string;
  absoluteTitle?: boolean;
  description: string;
  /** Short label in the breadcrumb trail. */
  crumb: string;
};

export const PAGES = {
  home: {
    path: "/",
    title: "Restaurant Management Software for Windows | RESTORA",
    absoluteTitle: true,
    crumb: "Home",
    description: "RESTORA is restaurant management software for Windows: POS, kitchen display, inventory, recipes, purchasing, finance and reports in one connected system.",
  },
  product: {
    path: "/product",
    title: "Restaurant Management Software Features",
    crumb: "Product",
    description: "Everything RESTORA Desktop runs for a restaurant: POS billing, kitchen tickets and display, inventory, purchasing, finance, analytics, staff and integrations.",
  },
  solutions: {
    path: "/solutions",
    title: "Solutions for Restaurants, Cafés and Kitchens",
    crumb: "Solutions",
    description: "How full-service restaurants, cafés, quick service counters, delivery and takeaway kitchens and prep kitchens run their day on RESTORA restaurant software.",
  },
  download: {
    path: "/download",
    title: "Download RESTORA Desktop for Windows",
    absoluteTitle: true,
    crumb: "Download",
    description: "Download RESTORA Desktop for Windows: the current release, installation steps, file sizes, SHA-256 checksums and system requirements for your restaurant PC.",
  },
  resources: {
    path: "/resources",
    title: "Resources: Release Notes, Requirements, Security",
    crumb: "Resources",
    description: "RESTORA resources: release notes, system requirements, the security overview, product guides and legal documents for restaurant owners and their teams.",
  },
  releaseNotes: {
    path: "/resources/release-notes",
    title: "RESTORA Desktop Release Notes",
    absoluteTitle: true,
    crumb: "Release notes",
    description: `RESTORA Desktop ${release.version} release notes: what is included, upgrade notes and known limitations of the restaurant management software for Windows.`,
  },
  security: {
    path: "/security",
    title: "Security: How RESTORA Protects Restaurant Data",
    absoluteTitle: true,
    crumb: "Security",
    description: "How RESTORA protects restaurant accounts, payments and data: sessions, roles, re-authentication, encrypted secrets, an audit log and local backups.",
  },
  about: {
    path: "/about",
    title: "About RESTORA",
    absoluteTitle: true,
    crumb: "About",
    description: "RESTORA is restaurant management software for Windows, built and run by Snehit and Prashanth. What it does, who it is for, and how to reach the team.",
  },
  contact: {
    path: "/contact",
    title: "Contact RESTORA",
    absoluteTitle: true,
    crumb: "Contact",
    description: "Contact RESTORA by email at restoramain@gmail.com with questions about the restaurant management software, a demonstration, downloads or support.",
  },
} satisfies Record<string, SitePage>;

/** A product module's page, from the module's own data. */
export const modulePage = (m: Module): SitePage => ({ path: `/product/${m.slug}`, title: m.seoTitle, crumb: m.name, description: m.metaDescription });

/** The indexable pages, in sitemap order. */
export const INDEXABLE_PAGES: SitePage[] = [PAGES.home, PAGES.product, ...MODULES.map(modulePage), PAGES.solutions, PAGES.download, PAGES.resources, PAGES.releaseNotes, PAGES.security, PAGES.about, PAGES.contact];

/** Breadcrumb labels by path: every indexable page, and the draft legal pages (shown, not indexed). */
export const BREADCRUMB_LABELS: Record<string, string> = Object.fromEntries([
  ...INDEXABLE_PAGES.map((p) => [p.path, p.crumb]),
  ["/privacy", "Privacy Policy"],
  ["/terms", "Terms of Service"],
]);
