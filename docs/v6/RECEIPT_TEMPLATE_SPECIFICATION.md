# Bill and receipt templates: specification (V6 increment 8)

| | |
|---|---|
| Increment | **8**: bill and receipt template editor (58 mm / 80 mm / A4). Builds on the 3c printer profile layer. |
| Status | SPECIFIED 2026-11-14 (implementation and evidence: `RESTORA_V6_EXECUTION_TRACKER.md`) |
| Security | SEC-V6-04 (`RESTORA_V6_SECURITY_PLAN.md`): template content is user-supplied text; structured fields only, no HTML or script; control bytes stripped before ESC/POS; escaped in every HTML view |
| Not changed | Order lines, prices, discounts, tax, totals, payments, invoice numbering, the GST split. A template decides **what is shown and the wording around it**, never an amount |

## 1. Decisions

1. **Structured configuration, not free layout.** A template is a validated JSON object (§3). There is no HTML, no
   markup, no expressions. This removes injection (SEC-V6-04) and keeps every renderer simple and testable.
2. **One renderer for preview and print.** The template is applied by the existing `Doc` builders
   (`integrations/printer/escpos.ts` `receiptDoc`), which feed both the ESC/POS bytes and the Windows HTML page. The
   preview in the editor is `docToHtml(receiptDoc(sampleBill, width, …, template))`, the very same function.
3. **The default template is today's receipt.** With no template configured, or with the default values, the output is
   byte-identical to the pre-V6 receipt (the golden SHA-256 values in `tests/integrations/kot-print.test.ts` stay).
4. **Immutable versions.** Saving creates a new `ReceiptTemplateVersion`; versions are never edited or deleted. The
   outlet's `ReceiptTemplate` points at its active version per format.
5. **Issued invoices reprint as issued.** A tax invoice records, at issue, the active template version of every format
   (`TaxInvoice.templateSnapshot`: `{"58": id | null, "80": id | null, "A4": id | null}`), because the same invoice may
   be printed on a 58 mm roll, an 80 mm roll or A4. A reprint of that invoice uses that version and the invoice's seller snapshot
   (ACC-D1, `41fc796`), so later template edits never change a document already handed to a customer.
6. **Statutory content cannot be hidden.** On a tax invoice: seller name, GSTIN, invoice number, date / time, every
   item line with its amount, the tax lines (CGST / SGST or IGST per rate), the total, and (when present) the seller
   address are always printed whatever the template says. A template can hide only optional content (phone, token,
   table, modifiers, notes, payment lines, the "Thank you" line) and the address on a non-invoice bill.
   **Compliance review item (not decided by engineering):** whether the printed invoice must carry the words
   "Tax Invoice", the buyer's details or HSN / SAC codes under GST Rule 46 for a restaurant's B2C invoice. Adding such
   wording would change how already-issued invoices reprint (decision 5), so it waits for a qualified tax reviewer
   (`RESTORA_V6_EXTERNAL_DEPENDENCIES.md`).
7. **Formats.** `58` (32 characters), `80` (42 / 48 characters, from the printer profile) and `A4` (a printable HTML
   page, opened by the browser's print dialog; never sent to a thermal printer). A template is chosen per outlet and
   format; the printer's paper width picks 58 or 80.
8. **No logo upload in V6.** An image pipeline (type / size limits, re-encoding, ESC/POS raster) is a separate piece of
   work; recorded as deferred, not silently dropped.

## 2. Data model (migration `…_receipt_templates`, additive)

- `ReceiptTemplate`: `id`, `organizationId`, `outletId`, `format` (`58` | `80` | `A4`), `activeVersionId`,
  timestamps. Unique (`outletId`, `format`).
- `ReceiptTemplateVersion`: `id`, `organizationId`, `templateId`, `version` (1, 2, …; unique per template),
  `config` (JSON text, validated by §3 on write and on read), `createdById`, `createdAt`. Never updated.
- `TaxInvoice.templateSnapshot` (nullable JSON text): the active version id per format when the invoice was issued
  (null, or a null entry = the default template). Invoices issued before this migration have none and keep printing
  with the default template, exactly as before. (The database plan named a single `templateVersionId`; one id cannot
  cover three formats, so the snapshot holds one per format.)

## 3. Configuration (all fields optional; missing = default)

| Field | Type / limit | Default | Effect |
|---|---|---|---|
| `headerLines` | up to 4 strings, 0–48 chars each | none | Printed centred under the outlet name (for example "Pure vegetarian", "FSSAI 1234…") |
| `showAddress` | boolean | true | Outlet address (always printed on a tax invoice) |
| `showPhone` | boolean | true | Outlet phone |
| `showToken` | boolean | true | Customer order token |
| `showTable` | boolean | true | Table / channel line (the time stays) |
| `showModifiers` | boolean | true | Modifier lines under an item |
| `showNotes` | boolean | true | Item notes |
| `footerLines` | up to 4 strings, 0–64 chars each | `["Thank you!"]` | Printed centred at the end |
| `paymentLines` | boolean | true | "Paid CASH …" lines |

Text fields: trimmed; control characters (U+0000–U+001F, U+007F–U+009F) refused by validation; the ESC/POS path also
strips them (defence in depth); every HTML view escapes them.

## 4. Permission

`settings.receipts` (Owner and Admin): view, preview and save templates. Saving is behind step-up re-auth
(`settings.manage`). Every save is audited (template id, version, the config). Other roles: 403.

## 5. Acceptance tests

1. Default template: receipt / bill / reprint bytes identical to the golden hashes at 32 / 42 / 48.
2. Each option changes only its own lines; amounts, tax lines and totals are identical with every option combination.
3. Statutory content of a tax invoice (seller, GSTIN, address, invoice number, lines, tax lines, total) is printed even
   when the template hides everything it can.
4. Header / footer text with control bytes is refused; HTML special characters are escaped in the preview and A4 page.
5. Saving creates version n+1; earlier versions are unchanged; the active pointer moves.
6. An invoice issued under version 1 reprints identically after version 2 is saved.
7. 58 / 80 / A4: every thermal line fits the width; the A4 page contains every line of the bill.
8. Only `settings.receipts` can read or save; save needs step-up; another organization's template is 404.
9. SQLite and PostgreSQL; the editor page in the browser (preview updates, save, version list).
