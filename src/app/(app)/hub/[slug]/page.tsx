import { gated } from "@/lib/auth/gate";
import { SectionHub } from "@/features/hub/SectionHub";
import { sectionBySlug } from "@/lib/nav";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return { title: `${sectionBySlug(slug)?.label ?? "Section"} — RESTORA` };
}

/** A section's landing page (UI phase 1): the section's pages as tiles. */
export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return gated(`/hub/${slug}`, () => <SectionHub slug={slug} />);
}
