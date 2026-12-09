import type { MetadataRoute } from "next";
import { SITE_URL } from "@/site/config";
import { INDEXABLE_PAGES } from "@/site/pages";

/**
 * The indexable public pages (src/site/pages.ts, the same list as the page metadata and llms.txt); the operator
 * application and the draft legal pages are never listed. No lastModified: the pages carry no real change date, and a
 * date that moves on every build teaches search engines to ignore it.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  return INDEXABLE_PAGES.map((p) => ({
    url: p.path === "/" ? SITE_URL : `${SITE_URL}${p.path}`,
    changeFrequency: "monthly",
    priority: p.path === "/" ? 1 : p.path.startsWith("/product") ? 0.8 : 0.6,
  }));
}
