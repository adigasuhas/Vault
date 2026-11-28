-- Expenses logged ahead of their date ("planned"): no ledger entry until the
-- date arrives, when they book themselves. Every existing expense is booked,
-- so they all keep pending = false.
ALTER TABLE "Expense" ADD COLUMN IF NOT EXISTS "pending" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Expense" ADD COLUMN IF NOT EXISTS "bookingError" TEXT;
CREATE INDEX IF NOT EXISTS "Expense_pending_date_idx" ON "Expense"("pending", "date");
