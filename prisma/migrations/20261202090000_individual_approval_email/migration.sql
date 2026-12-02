CREATE TABLE "IndividualApprovalEmail" (
    "externalUserId" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "queuedAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3),
    "firstAttemptAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "IndividualApprovalEmail_pkey" PRIMARY KEY ("externalUserId"),
    CONSTRAINT "IndividualApprovalEmail_membershipId_fkey" FOREIGN KEY ("membershipId")
        REFERENCES "Membership"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "IndividualApprovalEmail_membershipId_idx" ON "IndividualApprovalEmail"("membershipId");
CREATE INDEX "IndividualApprovalEmail_nextAttemptAt_idx" ON "IndividualApprovalEmail"("nextAttemptAt");
