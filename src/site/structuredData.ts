/**
 * Structured data (schema.org JSON-LD) for the public website, so search engines can tell what RESTORA is and where each
 * page sits. It states only facts the pages already show: no ratings, reviews or prices (Google treats invented ones as
 * spam), and no FAQ markup (the site has no FAQ section to describe).
 */
import { SITE_DESCRIPTION, SITE_EMAIL, SITE_NAME, SITE_URL } from "@/site/config";

export type JsonLdObject = Record<string, unknown>;

/** The absolute address of a site path; the home page is the bare origin, as in the sitemap. */
export const absoluteUrl = (path: string) => (path === "/" ? SITE_URL : `${SITE_URL}${path}`);

const ORG_ID = `${SITE_URL}/#organization`;

/** The home page: who publishes the site, the site itself, and the product. */
export function homeStructuredData(): JsonLdObject[] {
  return [
    { "@context": "https://schema.org", "@type": "Organization", "@id": ORG_ID, name: SITE_NAME, url: SITE_URL, logo: `${SITE_URL}/site/restora-mark.svg`, email: SITE_EMAIL },
    { "@context": "https://schema.org", "@type": "WebSite", "@id": `${SITE_URL}/#website`, name: SITE_NAME, url: SITE_URL, publisher: { "@id": ORG_ID } },
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: `${SITE_NAME} Desktop`,
      applicationCategory: "BusinessApplication",
      operatingSystem: "Windows",
      description: SITE_DESCRIPTION,
      url: SITE_URL,
      publisher: { "@id": ORG_ID },
    },
  ];
}

export type Crumb = { name: string; path: string };

/**
 * The trail for a path, Home first, from breadcrumb labels by path (src/site/pages.ts). Null on the home page, or when
 * the path or any step above it has no label (an unknown page shows no trail).
 */
export function breadcrumbTrail(pathname: string, labels: Readonly<Record<string, string>>): Crumb[] | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/" || !labels[path]) return null;
  const trail: Crumb[] = [{ name: labels["/"] ?? "Home", path: "/" }];
  let at = "";
  for (const part of path.split("/").filter(Boolean)) {
    at += `/${part}`;
    if (!labels[at]) return null;
    trail.push({ name: labels[at], path: at });
  }
  return trail;
}

/** Where a page sits, from the home page down (Home > Product > POS). */
export function breadcrumbs(trail: ReadonlyArray<{ name: string; path: string }>): JsonLdObject {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: trail.map((t, i) => ({ "@type": "ListItem", position: i + 1, name: t.name, item: absoluteUrl(t.path) })),
  };
}
