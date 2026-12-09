import { llmsFull } from "@/site/llms";

/** The full markdown description of RESTORA for AI assistants (src/site/llms.ts). Built once, at build time. */
export const dynamic = "force-static";

export function GET() {
  return new Response(llmsFull(), { headers: { "content-type": "text/plain; charset=utf-8" } });
}
