-- Reservations on RESTORA Desktop: per-booking duration, name-only guests, staff notes, the booking's source, lifecycle
-- timestamps (arrived / seated / completed / cancelled / no-show), a cancellation reason and the one-time "guest is late"
-- stamp; per-outlet default duration and grace period. Additive: nullable columns, and two integer columns with defaults
-- that keep today's behaviour (every existing booking holds its table for 90 minutes, as before).

-- AlterTable
ALTER TABLE "Outlet" ADD COLUMN     "reservationDurationMins" INTEGER NOT NULL DEFAULT 90,
ADD COLUMN     "reservationGraceMins" INTEGER NOT NULL DEFAULT 15;

-- AlterTable
ALTER TABLE "Reservation" ADD COLUMN     "arrivedAt" TIMESTAMP(3),
ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "cancelledAt" TIMESTAMP(3),
ADD COLUMN     "completedAt" TIMESTAMP(3),
ADD COLUMN     "durationMins" INTEGER NOT NULL DEFAULT 90,
ADD COLUMN     "guestName" TEXT,
ADD COLUMN     "guestPhone" TEXT,
ADD COLUMN     "lateNotifiedAt" TIMESTAMP(3),
ADD COLUMN     "noShowAt" TIMESTAMP(3),
ADD COLUMN     "seatedAt" TIMESTAMP(3),
ADD COLUMN     "source" TEXT,
ADD COLUMN     "staffNotes" TEXT;
