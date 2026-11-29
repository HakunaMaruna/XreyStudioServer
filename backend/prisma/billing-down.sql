-- Reversible down migration for tenant billing (PostgreSQL).
-- Drops auto-renew subscriptions and tenant-scoped plan/payment fields.

DROP TABLE IF EXISTS "BillingSubscription";

ALTER TABLE "Payment" DROP COLUMN IF EXISTS "planSnapshot";
ALTER TABLE "Payment" DROP COLUMN IF EXISTS "paidAt";
ALTER TABLE "Payment" DROP COLUMN IF EXISTS "refundedAt";

ALTER TABLE "SubscriptionPlan" DROP COLUMN IF EXISTS "description";
ALTER TABLE "SubscriptionPlan" DROP COLUMN IF EXISTS "currency";
ALTER TABLE "SubscriptionPlan" DROP COLUMN IF EXISTS "deviceLimit";
ALTER TABLE "SubscriptionPlan" DROP COLUMN IF EXISTS "features";
ALTER TABLE "SubscriptionPlan" DROP COLUMN IF EXISTS "highlight";
ALTER TABLE "SubscriptionPlan" DROP COLUMN IF EXISTS "sortOrder";
ALTER TABLE "SubscriptionPlan" DROP COLUMN IF EXISTS "organizationId";
