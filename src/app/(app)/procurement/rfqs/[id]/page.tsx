import { gated } from "@/lib/auth/gate";
import { RfqDetail } from "@/features/backoffice/rfq";

export const dynamic = "force-dynamic";
export const metadata = { title: "Request for quotation — RESTORA" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return gated(`/procurement/rfqs/${id}`, () => <RfqDetail id={id} />);
}
