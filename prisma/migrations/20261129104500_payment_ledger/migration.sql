-- Existing payment reconciliation writes this ledger; restore missing migration coverage.
CREATE TYPE "LedgerAccount" AS ENUM ('CUSTOMER_FUNDS', 'MERCHANT_BALANCE', 'PLATFORM_FEES', 'GATEWAY_SETTLEMENT');
CREATE TYPE "LedgerDirection" AS ENUM ('DEBIT', 'CREDIT');
CREATE TABLE "LedgerEntry" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "merchantId" TEXT NOT NULL,
  "paymentIntentId" TEXT,
  "paymentId" TEXT,
  "payoutId" TEXT,
  "account" "LedgerAccount" NOT NULL,
  "direction" "LedgerDirection" NOT NULL,
  "amountCents" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'ZAR',
  "balanceAfter" INTEGER,
  "description" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LedgerEntry_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "LedgerEntry_merchantId_idx" ON "LedgerEntry"("merchantId");
CREATE INDEX "LedgerEntry_account_idx" ON "LedgerEntry"("account");
CREATE INDEX "LedgerEntry_paymentIntentId_idx" ON "LedgerEntry"("paymentIntentId");
