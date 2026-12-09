import type { Metadata } from "next";
import Link from "next/link";
import { ProsePage } from "@/site/components/Prose";
import { SITE_EMAIL } from "@/site/config";
import { pageMetadata } from "@/site/metadata";
import { PAGES } from "@/site/pages";

export const metadata: Metadata = pageMetadata(PAGES.contact);

/** How to reach the people who run RESTORA (the owners' address, 2026-12-01). No phone or postal address is published. */
export default function ContactPage() {
  return (
    <ProsePage eyebrow="Contact" title="Contact RESTORA" intro="Write to the RESTORA team by email.">
      <h2>Email</h2>
      <p>
        <a href={`mailto:${SITE_EMAIL}`}>{SITE_EMAIL}</a>
      </p>
      <p>Write about the software, a demonstration, downloading and installing RESTORA Desktop, or help with your setup.</p>

      <h2>Before you write</h2>
      <ul>
        <li>
          Installing: the steps, file sizes and system requirements are on the <Link href="/download">download page</Link>.
        </li>
        <li>
          What is in the current release, and its known limits: <Link href="/resources/release-notes">release notes</Link>.
        </li>
        <li>
          How accounts, payments and data are protected: <Link href="/security">Security</Link>.
        </li>
      </ul>

      <h2>Guests of a restaurant</h2>
      <p>If you ordered from a restaurant that uses RESTORA, contact that restaurant about your order or your data: it holds them, not RESTORA.</p>
    </ProsePage>
  );
}
