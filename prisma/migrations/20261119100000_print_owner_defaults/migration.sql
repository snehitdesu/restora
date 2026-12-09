-- Owner request (2026-11-19): the bill prints by itself when it is paid, like the kitchen ticket when it is sent, and
-- kitchen tickets use the Owner's normal-size layout. Data only: no table or column changes.
--
--  * Every bill printer (role RECEIPT or BOTH) prints the receipt automatically when the bill is paid. Owners can turn
--    it off again per printer (Settings -> Printers -> "Print the receipt automatically when the bill is paid").
--  * "Large print on kitchen tickets (double size)" is switched off; the ticket is laid out like the Owner's sample.
--    Owners can turn it back on per printer.
--
-- New printers get the same defaults from the application (services/printing.ts printerSchema).
-- The SQLite and PostgreSQL copies of this file are identical.
UPDATE "Printer" SET "autoReceipt" = TRUE WHERE "role" IN ('RECEIPT', 'BOTH');
UPDATE "Printer" SET "kotDoubleSize" = FALSE;
