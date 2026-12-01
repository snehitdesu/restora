import type { Metadata } from "next";
import Link from "next/link";
import { ProsePage } from "@/site/components/Prose";
import { MODULES, SOLUTIONS } from "@/site/content";
import { SITE_EMAIL } from "@/site/config";
import { pageMetadata } from "@/site/metadata";
import { PAGES } from "@/site/pages";

export const metadata: Metadata = pageMetadata(PAGES.about);

/** Who makes RESTORA and what it is: only what the owners stated (2026-12-01) and what the rest of the site says. */
export default function AboutPage() {
  return (
    <ProsePage eyebrow="About" title="About RESTORA" intro="RESTORA is restaurant management software for Windows. It runs the POS, the kitchen, stock, buying, money and reports of a restaurant as one connected system.">
      <h2>Who runs RESTORA</h2>
      <p>RESTORA is built and run by Snehit and Prashanth.</p>

      <h2>What it does</h2>
      <ul>
        {MODULES.map((m) => (
          <li key={m.slug}>
            <Link href={`/product/${m.slug}`}>{m.name}</Link>: {m.summary}
          </li>
        ))}
      </ul>
      <p>
        See the whole system on the <Link href="/product">product page</Link>.
      </p>

      <h2>Who it is for</h2>
      <ul>
        {SOLUTIONS.map((s) => (
          <li key={s.name}>{s.name}</li>
        ))}
      </ul>
      <p>
        How each of them uses RESTORA: <Link href="/solutions">Solutions</Link>.
      </p>

      <h2>Contact</h2>
      <p>
        Email <a href={`mailto:${SITE_EMAIL}`}>{SITE_EMAIL}</a>, or see <Link href="/contact">Contact</Link>.
      </p>
    </ProsePage>
  );
}
