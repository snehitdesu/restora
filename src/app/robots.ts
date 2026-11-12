import type { MetadataRoute } from "next";
import { SITE_URL } from "@/site/config";
import { PROTECTED_PAGES } from "@/middleware";

/** Index the public website; keep crawlers out of the API, the operator app, guest links and the installer redirects. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/download/", "/api/", "/login", "/forgot-password", "/set-password", "/recover", "/t/", "/o/", ...PROTECTED_PAGES] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
