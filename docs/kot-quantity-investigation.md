# Printed KOT: quantity missing / print too light (runbook)

**Status:** code re-checked on RC.6 (`feat/password-recovery` @ `dce09db`, branch `feat/cyclic-customer-tokens`).
**Quantity:** not a code fault on RC.6 (or RC.5). **Faint print:** partly code (fixed on this branch), partly hardware.

## 1. Quantity on the kitchen ticket

The ticket is built once (`src/integrations/printer/escpos.ts kotDoc`, lines grouped by `src/domain/kotPrint.ts
groupKotLines`) and sent two ways:

| Printer | Path | What it receives |
|---|---|---|
| Network (LAN, port 9100–9109) | `printing.ts` → `bytes()` → TCP | ESC/POS bytes |
| Installed in Windows (USB / Bluetooth driver) | `printing.ts windowsPage` → `html.ts docToHtml` → RESTORA Desktop print agent (`desktop/main/printAgent.ts`) | an HTML page printed silently |

Every item line starts with the quantity: `5 x Paneer Butter Masala`, bold, double size (unless the printer's
"double size" is off), wrapped under the name. Identical preparations are summed (`2 + 3 → 5 x`). The footer reads
`Items: n   Qty: n`. `tests/integrations/kot-print.test.ts` checks this on both paths at 32, 42 and 48 columns.

So a ticket without quantities did not come from this code. Check, in order:

1. **Which build runs at the restaurant?** In the app (About) or: `Get-ChildItem "$env:LOCALAPPDATA\Programs","C:\Program Files" -Recurse -Filter Aharos.exe -ErrorAction SilentlyContinue | % { $_.FullName; $_.VersionInfo.ProductVersion }`
2. **Did RESTORA print it?** Settings › Printers › print jobs, or on a *copy* of the database
   (`%APPDATA%\Aharos\data\aharos.db`, copy it first):
   ```powershell
   Copy-Item "$env:APPDATA\Aharos\data\aharos.db" "$env:TEMP\aharos-copy.db"
   node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.env.TEMP+'/aharos-copy.db',{readOnly:true});console.log(JSON.stringify(db.prepare(`SELECT j.id, j.status, j.attempts, j.lastError, datetime(j.createdAt/1000,'unixepoch') AS created, p.name AS printer, p.transport, p.windowsPrinterName, p.width, p.paperWidthMm, p.kotDoubleSize, j.content, substr(j.html,1,400) AS html FROM PrintJob j JOIN Printer p ON p.id=j.printerId WHERE j.kind='KOT' ORDER BY j.createdAt DESC LIMIT 5`).all(),null,2))"
   ```
   `content` is exactly what was printed (table, items, notes, no customer details).
3. **Read the result:**

   | Finding | Meaning | Next step |
   |---|---|---|
   | `content` has `3 x …`, the paper does not | The printer cut or mis-rendered the page | Check the printer's width (`width`, `paperWidthMm`) against the roll; try `kotDoubleSize` off |
   | No KOT job for that order | The paper came from another device (aggregator tablet, another POS) | Trace that device |
   | `content` lacks the quantity | The site runs a different build | Compare that build's `escpos.ts` with this one |

## 2. Faint (light) kitchen tickets

**Code side (fixed on this branch, kitchen tickets only; receipts are byte-identical):**

- Windows printers: the page is Courier New at about 7 pt, a thin-stroke face; Chromium sent it in colour, so the
  thermal driver dithered the grey anti-aliased edges. Now: every KOT line bold, strokes thickened
  (`-webkit-text-stroke`), pure black, and the page is sent in monochrome (`hardware.ts ticketPrintOptions color:false`).
- Network ESC/POS printers: every KOT line bold and the ticket printed double-strike (`ESC G 1`; printers without it
  ignore it).

**Hardware side (no code can fix these):** print the printer's **self-test page** (usually hold FEED while switching
on). If the self-test is faint too:

| Printer | Check |
|---|---|
| Thermal (no ink) | Print density / darkness in the vendor utility; thermal paper quality and age; roll loaded the right way (coated side to the head); clean the head (isopropyl swab); the original power adapter |
| Impact / dot-matrix (ribbon) | Replace the ribbon |

## 3. Run the tests

```bash
npx vitest run tests/integrations/kot-print.test.ts tests/integrations/printer-html.test.ts tests/desktop/hardware-testpage.test.ts
npm test        # full SQLite suite (rebuilds the gitignored prisma/test.db only)
```
