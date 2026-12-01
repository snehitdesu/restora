import type { Metadata } from "next";
import Link from "next/link";
import { ProsePage } from "@/site/components/Prose";
import { JsonLd } from "@/site/components/JsonLd";
import { breadcrumbs } from "@/site/structuredData";
import { release } from "@/site/release";

export const metadata: Metadata = {
  title: "Release notes",
  description: `RESTORA Desktop ${release.version} release notes: what is included, upgrade notes and known limitations.`,
  alternates: { canonical: "/resources/release-notes" },
};

/** Public summary of the restaurant app's docs/release-notes.md and docs/archived-features.md. */
export default function ReleaseNotesPage() {
  return (
    <>
      <JsonLd data={breadcrumbs([{ name: "Home", path: "/" }, { name: "Resources", path: "/resources" }, { name: "Release notes", path: "/resources/release-notes" }])} />
      <ProsePage
      eyebrow="Release notes"
      title={`RESTORA Desktop ${release.version}`}
      intro={
        release.verified
          ? "The restaurant operating system for one Windows computer."
          : release.testBuild
            ? "This release has not passed release verification. It is offered for download only as an unverified test build; see its known limits on the download page."
            : "This release is being verified and is not available for download yet."
      }
    >
      <h2>What RESTORA Desktop is</h2>
      <p>A restaurant operating system for one restaurant, installed on a Windows computer: the app, its local server and its database all run on that computer.</p>
      <table>
        <thead>
          <tr>
            <th scope="col">Area</th>
            <th scope="col">Included</th>
          </tr>
        </thead>
        <tbody>
          {[
            ["POS", "Dine-in, takeaway and delivery orders; menu with variants and modifiers; rounds; discounts; split and partial payments by cash, card terminal and UPI; refunds; bills and receipts; safe retries."],
            ["Kitchen", "KOTs per station; kitchen display (accept, preparing, ready, served); voids; automatic KOT printing."],
            ["Inventory", "Materials, units and conversions; versioned recipes with approval and costing; recipe-based consumption; opening stock, adjustments, issues, stock counts, wastage and production; append-only ledger at weighted average cost."],
            ["Procurement", "Indents, purchase orders, goods receipts, vendor bills, vendor payments, dues and aging."],
            ["Finance", "GST-ready invoices and credit notes, gap-free per financial year; expenses; petty cash; cash drawer with expected cash and variance; daily reconciliation and closing; profit and loss."],
            ["Analytics and reports", "Sales, menu, inventory and finance analytics; reports with CSV and background exports."],
            ["Hardware and integrations", "Network ESC/POS printers and cash drawer, Twilio SMS and WhatsApp (contract-tested, needs internet), CSV and Tally XML accounting export."],
            ["Security and data", "Roles per outlet, step-up re-authentication, session security, audit log, encrypted integration secrets, local backups and restore."],
          ].map(([a, b]) => (
            <tr key={a}>
              <td>
                <strong>{a}</strong>
              </td>
              <td>{b}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Upgrading</h2>
      <ul>
        <li>RESTORA Desktop upgrades an earlier installation in place and keeps its data. Make a backup before upgrading.</li>
        <li>You may need to sign in once more after the upgrade.</li>
      </ul>

      <h2>Known limitations</h2>
      <ul>
        <li>Windows only; one computer per installation.</li>
        <li>No multi-factor authentication.</li>
        <li>The Windows installer is not code-signed yet, so SmartScreen may warn.</li>
        <li>Password-reset email needs an email provider and an internet connection. Otherwise the owner or a manager issues the link.</li>
        <li>The Twilio messaging adapter has not yet run against a live account.</li>
      </ul>

      <h2>Compliance limitations</h2>
      <p>RESTORA produces GST-ready records. It is not a certified GST invoicing system: no e-invoicing (IRN or signed QR), no digital signature, no debit notes or invoice cancellation, and no GSTR filing. There is no consent capture or erasure workflow for guest data yet. Professional review is required.</p>

      <h2>Not in RESTORA Desktop</h2>
      <ul>
        <li>Guest QR ordering and online payment gateways.</li>
        <li>Captain and manager phone apps.</li>
        <li>Live Swiggy and Zomato connections, and live accounting sync with Tally, Zoho or QuickBooks.</li>
        <li>Coupons, campaigns and referrals.</li>
        <li>Several restaurant businesses in one installation.</li>
        <li>E-invoicing and GST returns.</li>
      </ul>

      <p>
        <Link href="/download">{release.verified ? `Download RESTORA Desktop ${release.version}` : "Download and installation"}</Link>
      </p>
      </ProsePage>
    </>
  );
}
