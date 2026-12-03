-- Reversible down migration for per-user speed shaping fields.
ALTER TABLE "User" DROP COLUMN IF EXISTS "speedLimitUpMbps";
ALTER TABLE "User" DROP COLUMN IF EXISTS "speedLimitDownMbps";
ALTER TABLE "User" DROP COLUMN IF EXISTS "speedLimitExpiresAt";
