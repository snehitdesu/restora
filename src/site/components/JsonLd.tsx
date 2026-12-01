/**
 * One JSON-LD block for search engines (src/site/structuredData.ts). A data block, not a script: the browser never runs it,
 * so the Content-Security-Policy is unaffected. "<" is escaped so no text in the data can close the element.
 */
export function JsonLd({ data }: { data: object | object[] }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }} />;
}
