import { createHmac } from 'node:crypto';
import { UnauthorizedException, type RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import type { PrismaService } from '../prisma/prisma.service';
import { IndividualApprovalEmailService } from './individual-approval-email';

const approval = {
  type: 'applicantReviewed',
  sandboxMode: false,
  applicantType: 'individual',
  levelName: 'stackaura-representative-kyc-live',
  reviewStatus: 'completed',
  reviewResult: { reviewAnswer: 'GREEN' },
  externalUserId: 'registered-applicant',
};

function webhook(body = approval, key = 'test-signing-secret') {
  const rawBody = Buffer.from(JSON.stringify(body));
  const headers: Record<string, string> = {
    'X-Payload-Digest': createHmac('sha256', key).update(rawBody).digest('hex'),
    'X-Payload-Digest-Alg': 'HMAC_SHA256_HEX',
  };
  return { body, rawBody, get: (name: string) => headers[name] } as unknown as RawBodyRequest<Request>;
}

describe('Individual approval email', () => {
  const queue = {
    updateMany: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
  };
  const service = new IndividualApprovalEmailService({ individualApprovalEmail: queue } as unknown as PrismaService);

  beforeEach(() => {
    jest.resetAllMocks();
    jest.replaceProperty(process, 'env', {
      ...process.env,
      SUMSUB_APPROVAL_WEBHOOK_SECRET: 'test-signing-secret',
      KYC_APPROVAL_FROM_EMAIL: 'StackAura <verification@example.test>',
      SUPPORT_RESEND_API_KEY: 'test-key',
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it('queues the signed live approval against a pre-registered applicant once', async () => {
    await service.queueApproval(webhook());
    expect(queue.updateMany).toHaveBeenCalledWith({
      where: { externalUserId: approval.externalUserId, queuedAt: null },
      data: { queuedAt: expect.any(Date), nextAttemptAt: expect.any(Date) },
    });
  });

  it('rejects invalid signatures and ignores test, sandbox and rejected events', async () => {
    await expect(service.queueApproval(webhook(approval, 'wrong-key'))).rejects.toThrow(UnauthorizedException);
    await service.queueApproval(webhook({ ...approval, sandboxMode: true }));
    const testEvent = { ...approval, testMode: true };
    await service.queueApproval(webhook(testEvent));
    await service.queueApproval(webhook({ ...approval, reviewResult: { reviewAnswer: 'RED' } }));
    expect(queue.updateMany).not.toHaveBeenCalled();
  });

  it('sends to the StackAura account email and uses the same idempotency key on retry', async () => {
    queue.findMany.mockResolvedValue([{
      externalUserId: approval.externalUserId,
      nextAttemptAt: new Date(),
      firstAttemptAt: null,
      membership: { role: 'OWNER', user: { email: 'owner@example.test', isActive: true } },
    }]);
    queue.updateMany.mockResolvedValue({ count: 1 });
    const fetchMock = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    await service.deliverPending();
    expect(queue.update).toHaveBeenCalledWith({
      where: { externalUserId: approval.externalUserId },
      data: { nextAttemptAt: expect.any(Date) },
    });
    await service.deliverPending();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, request] of fetchMock.mock.calls) {
      expect(url).toBe('https://api.resend.com/emails');
      expect(request?.headers).toMatchObject({
        'Idempotency-Key': 'individual-approval/' + approval.externalUserId,
      });
      expect(JSON.parse(String(request?.body))).toMatchObject({ to: ['owner@example.test'] });
    }
    expect(queue.update).toHaveBeenLastCalledWith({
      where: { externalUserId: approval.externalUserId },
      data: { sentAt: expect.any(Date), nextAttemptAt: null },
    });
  });
});
