/**
 * /llms.txt and /llms-full.txt: a plain-markdown description of the site for AI assistants (an emerging convention, not a
 * ranking factor). Built from the same data as the sitemap and the pages (src/site/pages.ts, src/site/content.ts), so it
 * changes when they do and never says more than the site says.
 */
import { MODULES, SOLUTIONS } from "@/site/content";
import { SITE_DESCRIPTION, SITE_EMAIL, SITE_NAME, SITE_URL } from "@/site/config";
import { INDEXABLE_PAGES } from "@/site/pages";
import { absoluteUrl } from "@/site/structuredData";

const header = () => [`# ${SITE_NAME}`, "", `> ${SITE_DESCRIPTION}`, "", `${SITE_NAME} is built and run by Snehit and Prashanth. Contact: ${SITE_EMAIL}.`];

/** The short index: what RESTORA is and every public page, one line each. */
export function llmsIndex(): string {
  return [
    ...header(),
    "",
    "## Pages",
    "",
    ...INDEXABLE_PAGES.map((p) => `- [${p.crumb}](${absoluteUrl(p.path)}): ${p.description}`),
    "",
    "## Optional",
    "",
    `- [Full detail](${SITE_URL}/llms-full.txt): every module and what it does, and who RESTORA is for`,
    "",
  ].join("\n");
}

/** The full detail: every module with its capabilities, and the kinds of restaurant it is for. */
export function llmsFull(): string {
  const modules = MODULES.flatMap((m) => [
    `### ${m.name}`,
    "",
    `${absoluteUrl(`/product/${m.slug}`)}`,
    "",
    m.lead,
    "",
    ...m.capabilities.map((c) => `- ${c.title}: ${c.body}`),
    ...(m.note ? ["", m.note] : []),
    "",
  ]);
  const solutions = SOLUTIONS.flatMap((s) => [`### ${s.name}`, "", s.body, ...(s.limit ? ["", s.limit] : []), ""]);
  return [...header(), "", `Pages: ${SITE_URL}/llms.txt`, "", "## Modules", "", ...modules, "## Who it is for", "", ...solutions].join("\n");
}
