/**
 * Payment reconciliation from the gateway's own report (must-do): the Owner or accountant downloads the payments /
 * settlement report from the gateway's dashboard (Razorpay: Reports > Payments or Settlement recon) and uploads it on
 * the Reconciliation screen; no API keys needed, and it works while live payments are still being set up.
 *
 * Columns are found by name (any case, spaces or underscores): the payment reference (entity_id, payment_id, id,
 * transaction_id), the amount in rupees (amount, credit, gross_amount) and, when present, the status and the row type.
 * Only payment rows are kept (a settlement report also lists refunds, adjustments and fees). Pure.
 */
import { csvKey, CsvParseError, parseCSV } from "@/domain/csv";
import type { PaymentSettlementRow } from "@/integrations/payment/types";

const REF = ["entityid", "paymentid", "id", "transactionid", "paymentreference"];
const AMOUNT = ["amount", "credit", "grossamount", "paymentamount"];
const STATUS = ["status", "paymentstatus"];
const TYPE = ["type", "entitytype"];
const WHEN = ["settledat", "createdat", "date", "paymentdate"];

const pick = (keys: string[], wanted: string[]) => wanted.map(csvKey).find((k) => keys.includes(k));

function statusOf(raw: string | undefined): PaymentSettlementRow["status"] | null {
  const s = (raw ?? "captured").trim().toLowerCase();
  if (["captured", "settled", "success", "paid", "processed"].includes(s)) return "CAPTURED";
  if (s.startsWith("refund")) return "REFUNDED";
  if (["failed", "failure"].includes(s)) return "FAILED";
  return null; // authorized, created, pending: not money yet
}

export function parseSettlementCsv(text: string, now = new Date()): PaymentSettlementRow[] {
  const csv = parseCSV(text);
  const ref = pick(csv.keys, REF);
  const amount = pick(csv.keys, AMOUNT);
  if (!ref || !amount) throw new CsvParseError("The report needs a payment reference column (entity_id or payment_id) and an amount column");
  const status = pick(csv.keys, STATUS), type = pick(csv.keys, TYPE), when = pick(csv.keys, WHEN);
  const out: PaymentSettlementRow[] = [];
  for (const r of csv.rows) {
    if (type && r.cells[type] && r.cells[type].trim().toLowerCase() !== "payment") continue;
    const id = (r.cells[ref] ?? "").trim();
    if (!id) continue;
    const value = Number((r.cells[amount] ?? "").replace(/[₹,\s]/g, ""));
    if (!Number.isFinite(value)) throw new CsvParseError(`Amount "${r.cells[amount]}" is not a number`, r.line);
    const st = statusOf(status ? r.cells[status] : undefined);
    if (!st) continue;
    const at = when && r.cells[when] ? new Date(r.cells[when]) : now;
    out.push({ providerRef: id, amount: Math.round(value * 100) / 100, status: st, settledAt: Number.isNaN(at.getTime()) ? now : at });
  }
  if (!out.length) throw new CsvParseError("No payment rows found in the report");
  return out;
}
