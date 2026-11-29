-- Refund ledger and transactional outbox. No financial operations are performed by this migration.
CREATE UNIQUE INDEX "Payment_id_merchantId_key" ON "Payment"(id,"merchantId");
CREATE TABLE "PaystackRefund" (
  id TEXT PRIMARY KEY,
  "merchantId" TEXT NOT NULL REFERENCES "Merchant"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "paymentId" TEXT NOT NULL,
  "requestedByUserId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "transactionReference" TEXT NOT NULL,
  "refundReference" TEXT NOT NULL UNIQUE,
  "amountCents" INTEGER NOT NULL CHECK ("amountCents">0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  "testMode" BOOLEAN NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('unknown','pending','processing','needs_attention','processed','failed')),
  "providerRefundId" TEXT,
  version INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE ("merchantId","idempotencyKey"),
  CONSTRAINT "PaystackRefund_paymentId_merchantId_fkey" FOREIGN KEY ("paymentId","merchantId") REFERENCES "Payment"(id,"merchantId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "PaystackRefund_paymentId_idx" ON "PaystackRefund"("paymentId");
CREATE INDEX "PaystackRefund_state_updatedAt_idx" ON "PaystackRefund"(state,"updatedAt");
CREATE TABLE "PaystackRefundOutbox" (
  id TEXT PRIMARY KEY,
  "refundId" TEXT NOT NULL REFERENCES "PaystackRefund"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "merchantId" TEXT NOT NULL REFERENCES "Merchant"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  version INTEGER NOT NULL,
  payload JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "deliveredAt" TIMESTAMPTZ,
  UNIQUE ("refundId",version)
);
CREATE INDEX "PaystackRefundOutbox_deliveredAt_createdAt_idx" ON "PaystackRefundOutbox"("deliveredAt","createdAt");
