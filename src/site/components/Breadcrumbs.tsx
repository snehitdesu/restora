"use client";

/**
 * The visible breadcrumb trail (Home / Product / POS) on every site page below the home page, and the matching
 * BreadcrumbList data for search engines, both from one trail so they cannot disagree. Rendered by the site layout; the
 * labels come from src/site/pages.ts on the server, so the page list is not sent to the browser.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { JsonLd } from "@/site/components/JsonLd";
import { breadcrumbTrail, breadcrumbs } from "@/site/structuredData";

export function Breadcrumbs({ labels }: { labels: Readonly<Record<string, string>> }) {
  const trail = breadcrumbTrail(usePathname() ?? "/", labels);
  if (!trail) return null;
  return (
    <nav aria-label="Breadcrumb" className="s-wrap s-crumbs">
      <ol>
        {trail.map((c, i) => (
          <li key={c.path}>{i < trail.length - 1 ? <Link href={c.path}>{c.name}</Link> : <span aria-current="page">{c.name}</span>}</li>
        ))}
      </ol>
      <JsonLd data={breadcrumbs(trail)} />
    </nav>
  );
}
