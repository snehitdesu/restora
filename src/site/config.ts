/**
 * Public website configuration.
 *
 * SITE_URL is the canonical origin used for metadata, the sitemap and Open
 * Graph. It is not known yet (no production domain has been chosen), so it
 * comes from the environment; the localhost fallback keeps development working
 * and is never presented as a real domain.
 */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/+$/, "");

export const SITE_NAME = "RESTORA";
/** The public contact address (the owners' choice, 2026-12-01). */
export const SITE_EMAIL = "restoramain@gmail.com";
/** The share image (1200 x 630) for links to any page. */
export const SITE_OG_IMAGE = { url: "/site/og.png", width: 1200, height: 630, alt: "RESTORA, the operating system for restaurants" };
export const SITE_TAGLINE = "The Operating System for Restaurants";
export const SITE_DESCRIPTION =
  "RESTORA is restaurant management software for Windows that runs POS, kitchen display, inventory, recipes, procurement, finance and analytics as one connected system on the restaurant's own computer.";


export const NAV = [
  { href: "/product", label: "Product" },
  { href: "/solutions", label: "Solutions" },
  { href: "/#demo", label: "Demo" },
  { href: "/resources", label: "Resources" },
] as const;

export const FOOTER = [
  {
    title: "Product",
    links: [
      { href: "/product/pos", label: "POS" },
      { href: "/product/kitchen", label: "Kitchen (KOT and KDS)" },
      { href: "/product/inventory", label: "Inventory" },
      { href: "/product/procurement", label: "Procurement" },
      { href: "/product/finance", label: "Finance" },
      { href: "/product/analytics", label: "Analytics" },
      { href: "/product/staff", label: "Staff and roles" },
      { href: "/product/integrations", label: "Integrations" },
    ],
  },
  {
    title: "Get RESTORA",
    links: [
      { href: "/download", label: "Download" },
      { href: "/download#install", label: "Installation" },
      { href: "/#demo", label: "Interactive demo" },
      { href: "/solutions", label: "Solutions" },
    ],
  },
  {
    title: "Resources",
    links: [
      { href: "/resources", label: "Resources" },
      { href: "/resources/release-notes", label: "Release notes" },
      { href: "/download#requirements", label: "System requirements" },
      { href: "/security", label: "Security" },
    ],
  },
  {
    title: "Company",
    links: [
      { href: "/about", label: "About" },
      { href: "/contact", label: "Contact" },
      { href: "/privacy", label: "Privacy Policy" },
      { href: "/terms", label: "Terms of Service" },
    ],
  },
] as const;
