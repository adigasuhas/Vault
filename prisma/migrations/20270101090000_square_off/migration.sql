-- Money kept aside (Savings, Family support) and squaring off a month.
ALTER TABLE "Category" ADD COLUMN IF NOT EXISTS "keptAside" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Category" SET "keptAside" = true WHERE lower("name") IN ('savings', 'family support');

ALTER TABLE "BudgetPlan" ADD COLUMN IF NOT EXISTS "squaredOffAt" TIMESTAMP(3);
ALTER TABLE "BudgetPlan" ADD COLUMN IF NOT EXISTS "squareOff" JSONB;
