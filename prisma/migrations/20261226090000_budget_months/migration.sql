-- A category's budget can repeat only in chosen months (YYYY-MM). Empty, as
-- for every existing category, keeps today's behaviour: every month.
ALTER TABLE "Category" ADD COLUMN IF NOT EXISTS "budgetMonths" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
