-- Reversible down migration for device IP addresses (PostgreSQL).
ALTER TABLE "Device" DROP COLUMN IF EXISTS "ipAddress";
