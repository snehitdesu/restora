-- Roadmap G-26: tables on a floor plan (cell and size on the floor's grid; null = not placed yet)
-- Only columns are added (no table rebuild: a rebuild would copy the table on every installed desktop).

-- AlterTable
ALTER TABLE "RestaurantTable" ADD COLUMN "planX" INTEGER;
ALTER TABLE "RestaurantTable" ADD COLUMN "planY" INTEGER;
ALTER TABLE "RestaurantTable" ADD COLUMN "planW" INTEGER NOT NULL DEFAULT 2;
ALTER TABLE "RestaurantTable" ADD COLUMN "planH" INTEGER NOT NULL DEFAULT 2;
ALTER TABLE "RestaurantTable" ADD COLUMN "planShape" TEXT NOT NULL DEFAULT 'SQUARE';
