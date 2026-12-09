-- Allergens and spice level on menu items (kitchen tickets and the guest menu). Additive: two nullable columns;
-- every existing item stays as it is.

-- AlterTable
ALTER TABLE "MenuItem" ADD COLUMN "allergens" TEXT;
ALTER TABLE "MenuItem" ADD COLUMN "spiceLevel" INTEGER;

