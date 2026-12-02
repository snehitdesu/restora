"use client";

import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/ui/Icon";
import { PageHeader } from "@/components/ui/Page";
import { useNavItems } from "@/lib/navContext";
import { sectionBySlug, sectionItems } from "@/lib/nav";

/**
 * A section's landing page (UI phase 1): every page of the section the user can open, as tiles with what each is for.
 * Phone-friendly: one column, then two, then three.
 */
export function SectionHub({ slug }: { slug: string }) {
  const items = useNavItems();
  const meta = sectionBySlug(slug);
  if (!meta || meta.section === "Setup") notFound();
  const pages = sectionItems(meta.section, items);
  return (
    <>
      <PageHeader title={meta.label} subtitle={meta.description} />
      {pages.length === 0 ? (
        <p className="text-sm text-ink-600">Your role has no pages in this section at this outlet.</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label={`${meta.label} pages`}>
          {pages.map((p) => (
            <li key={p.href}>
              <Link href={p.href}
                className="group flex h-full items-start gap-3 rounded-xl border border-ink-200 bg-paper p-4 shadow-card outline-none transition-colors hover:border-brand-300 hover:bg-ink-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700"><Icon name={p.icon} className="h-5 w-5" /></span>
                <span className="min-w-0">
                  <span className="block font-semibold text-ink-900">{p.label}</span>
                  <span className="mt-0.5 block text-sm text-ink-600">{p.description}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
