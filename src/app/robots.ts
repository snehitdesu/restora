import type { MetadataRoute } from "next";
import { SITE_URL } from "@/site/config";
import { PROTECTED_PAGES } from "@/middleware";

/** Never crawled: the API, the operator app, sign-in and guest links, and the installer redirects. */
const PRIVATE_PATHS = ["/download/", "/api/", "/login", "/forgot-password", "/set-password", "/recover", "/t/", "/o/", ...PROTECTED_PAGES];

/**
 * AI search and assistant crawlers, named so the site can be cited in their answers (the owner's decision, 2026-12-01:
 * it also means the public pages can feed those models). A crawler named in its own group ignores the "*" group, so the
 * group repeats the private paths.
 */
const AI_CRAWLERS = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-SearchBot", "PerplexityBot", "Google-Extended"];

/** Index the public website; keep every crawler out of the private paths. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: PRIVATE_PATHS },
      { userAgent: AI_CRAWLERS, allow: "/", disallow: PRIVATE_PATHS },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
