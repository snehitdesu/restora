import { llmsIndex } from "@/site/llms";

/** A short markdown index of the public website for AI assistants (src/site/llms.ts). Built once, at build time. */
export const dynamic = "force-static";

export function GET() {
  return new Response(llmsIndex(), { headers: { "content-type": "text/plain; charset=utf-8" } });
}
