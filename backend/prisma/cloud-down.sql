-- Reversible down migration for cloud accounts (PostgreSQL).
DROP TABLE IF EXISTS "CloudMessage";
DROP TABLE IF EXISTS "CloudLink";
DROP TABLE IF EXISTS "CloudEntitlement";
DROP TABLE IF EXISTS "CloudPlan";
DROP TABLE IF EXISTS "CloudPayment";
DROP TABLE IF EXISTS "CloudLedger";
DROP TABLE IF EXISTS "CloudAccount";
DROP TYPE IF EXISTS "CloudFeature";
DROP TYPE IF EXISTS "CloudAccountStatus";
