-- Reversible down migration for inbound traffic shaping fields.
ALTER TABLE "Inbound" DROP COLUMN IF EXISTS "speedUpMbps";
ALTER TABLE "Inbound" DROP COLUMN IF EXISTS "speedDownMbps";
