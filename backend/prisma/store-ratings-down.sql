-- Reversible down migration for store ratings/recommended flag (PostgreSQL).
DROP TABLE IF EXISTS "StoreRating";
ALTER TABLE "StorePlugin" DROP COLUMN IF EXISTS "recommended";
