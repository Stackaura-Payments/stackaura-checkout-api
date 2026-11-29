-- Restore migration coverage for the existing payment idempotency model.
CREATE TABLE "IdempotencyKey" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "merchantId" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "paymentId" TEXT,
  "paymentIntentId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "IdempotencyKey_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "IdempotencyKey_merchantId_scope_idempotencyKey_key" ON "IdempotencyKey"("merchantId", "scope", "idempotencyKey");
CREATE INDEX "IdempotencyKey_merchantId_idx" ON "IdempotencyKey"("merchantId");
CREATE INDEX "IdempotencyKey_paymentId_idx" ON "IdempotencyKey"("paymentId");
CREATE INDEX "IdempotencyKey_paymentIntentId_idx" ON "IdempotencyKey"("paymentIntentId");
