-- A ledger entry can carry a flag (BALANCE_EDIT: the user set the account's
-- balance by hand) and the comment they gave. Existing entries have none.
ALTER TABLE "LedgerEntry" ADD COLUMN IF NOT EXISTS "flag" TEXT;
ALTER TABLE "LedgerEntry" ADD COLUMN IF NOT EXISTS "flagNote" TEXT;
