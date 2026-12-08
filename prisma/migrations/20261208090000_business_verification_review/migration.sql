CREATE TABLE "BusinessVerificationReview" (
    "id" TEXT NOT NULL,
    "merchantId" TEXT NOT NULL,
    "reviewerUserId" TEXT NOT NULL,
    "previousStatus" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BusinessVerificationReview_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BusinessVerificationReview_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "BusinessVerification"("merchantId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "BusinessVerificationReview_merchantId_createdAt_idx" ON "BusinessVerificationReview"("merchantId", "createdAt");
ALTER TABLE "BusinessVerificationReview" ENABLE ROW LEVEL SECURITY;
