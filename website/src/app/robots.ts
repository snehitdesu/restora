import type { MetadataRoute } from "next";
import { SITE_URL } from "@/site/config";

/** The whole website is public; it serves no API and no application. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/download/"] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
