-- Roadmap G-26: tables on a floor plan (cell and size on the floor's grid; null = not placed yet)

-- AlterTable
ALTER TABLE "RestaurantTable" ADD COLUMN     "planH" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN     "planShape" TEXT NOT NULL DEFAULT 'SQUARE',
ADD COLUMN     "planW" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN     "planX" INTEGER,
ADD COLUMN     "planY" INTEGER;

