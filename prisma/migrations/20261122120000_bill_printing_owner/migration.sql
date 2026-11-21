-- Owner request (2026-11-22): bills print like the kitchen ticket, in the Owner's sample layout.
--  * Printer.autoBill: print the (proforma) bill together with the kitchen ticket when the order is sent to the
--    kitchen ("KOT & Print"). Switched ON for every existing bill printer (role RECEIPT or BOTH), as the Owner asked;
--    it can be turned off per printer (Settings -> Printers). New printers get it from the application.
--  * Outlet.upiVpa: the outlet's UPI id, for the "Scan to pay" QR on a proforma bill. Optional; no QR when empty.
--  * Outlet.fssaiNo: the outlet's FSSAI licence number, printed on bills when set.
-- Additive. The SQLite and PostgreSQL copies of this file are identical.
ALTER TABLE "Printer" ADD COLUMN "autoBill" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Printer" SET "autoBill" = TRUE WHERE "role" IN ('RECEIPT', 'BOTH');
ALTER TABLE "Outlet" ADD COLUMN "upiVpa" TEXT;
ALTER TABLE "Outlet" ADD COLUMN "fssaiNo" TEXT;
