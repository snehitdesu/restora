-- Reservations on RESTORA Desktop: per-booking duration, name-only guests, staff notes, the booking's source, lifecycle
-- timestamps (arrived / seated / completed / cancelled / no-show), a cancellation reason and the one-time "guest is late"
-- stamp; per-outlet default duration and grace period. Additive: nullable columns, and two integer columns with defaults
-- that keep today's behaviour (every existing booking holds its table for 90 minutes, as before).

-- AlterTable
ALTER TABLE "Outlet" ADD COLUMN "reservationDurationMins" INTEGER NOT NULL DEFAULT 90;
ALTER TABLE "Outlet" ADD COLUMN "reservationGraceMins" INTEGER NOT NULL DEFAULT 15;

-- AlterTable
ALTER TABLE "Reservation" ADD COLUMN "guestName" TEXT;
ALTER TABLE "Reservation" ADD COLUMN "guestPhone" TEXT;
ALTER TABLE "Reservation" ADD COLUMN "durationMins" INTEGER NOT NULL DEFAULT 90;
ALTER TABLE "Reservation" ADD COLUMN "staffNotes" TEXT;
ALTER TABLE "Reservation" ADD COLUMN "source" TEXT;
ALTER TABLE "Reservation" ADD COLUMN "arrivedAt" DATETIME;
ALTER TABLE "Reservation" ADD COLUMN "seatedAt" DATETIME;
ALTER TABLE "Reservation" ADD COLUMN "completedAt" DATETIME;
ALTER TABLE "Reservation" ADD COLUMN "cancelledAt" DATETIME;
ALTER TABLE "Reservation" ADD COLUMN "noShowAt" DATETIME;
ALTER TABLE "Reservation" ADD COLUMN "cancelReason" TEXT;
ALTER TABLE "Reservation" ADD COLUMN "lateNotifiedAt" DATETIME;
