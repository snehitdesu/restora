/**
 * A site page's metadata from its entry in src/site/pages.ts: title, description, its own canonical address, and the
 * share tags. A page's openGraph replaces the layout's rather than merging with it, so the share image is repeated here.
 */
import type { Metadata } from "next";
import { SITE_NAME, SITE_OG_IMAGE } from "@/site/config";
import type { SitePage } from "@/site/pages";

export function pageMetadata(p: SitePage): Metadata {
  const shareTitle = p.absoluteTitle ? p.title : `${p.title} | ${SITE_NAME}`;
  return {
    title: p.absoluteTitle ? { absolute: p.title } : p.title,
    description: p.description,
    alternates: { canonical: p.path },
    openGraph: { type: "website", siteName: SITE_NAME, url: p.path, title: shareTitle, description: p.description, images: [SITE_OG_IMAGE] },
    twitter: { card: "summary_large_image", title: shareTitle, description: p.description, images: [SITE_OG_IMAGE.url] },
  };
}
