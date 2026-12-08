import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { externalUserId, sandboxStatus } from './sumsub-sandbox';

type ApprovalStore = Pick<Prisma.TransactionClient, 'merchant'>;

export async function assertLivePaymentApproval(
  store: ApprovalStore,
  merchantId: string,
) {
  const merchant = await store.merchant.findUnique({
    where: { id: merchantId },
    select: {
      isActive: true,
      businessVerification: { select: { status: true } },
      memberships: {
        where: { role: 'OWNER', user: { isActive: true } },
        select: { userId: true },
      },
    },
  });

  if (
    merchant?.isActive &&
    merchant.businessVerification?.status === 'VERIFIED'
  ) {
    for (const owner of merchant.memberships) {
      const applicantId = externalUserId(merchantId, `live:${owner.userId}`);
      const identity = await sandboxStatus(applicantId, true);
      if (identity.status === 'APPROVED') return;
    }
  }

  throw new ForbiddenException(
    'Approved individual and business verification are required for live payments and live API keys',
  );
}
