import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  Controller, HttpCode, Injectable, Logger, Post, Req,
  ServiceUnavailableException, UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';

const retryWindowMs = 23 * 60 * 60 * 1000;
const retryDelayMs = 5 * 60 * 1000;
const claimDurationMs = 60 * 1000;

@Injectable()
export class IndividualApprovalEmailService {
  private readonly logger = new Logger(IndividualApprovalEmailService.name);

  constructor(private readonly prisma: PrismaService) {}

  async queueApproval(req: RawBodyRequest<Request>) {
    const secret = process.env.SUMSUB_APPROVAL_WEBHOOK_SECRET?.trim();
    if (!secret) throw new ServiceUnavailableException('Approval webhook is unavailable');
    const digest = req.get('X-Payload-Digest');
    if (!req.rawBody || req.get('X-Payload-Digest-Alg') !== 'HMAC_SHA256_HEX' ||
        !digest || !/^[a-f0-9]{64}$/i.test(digest)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
    const expected = createHmac('sha256', secret).update(req.rawBody).digest();
    if (!timingSafeEqual(expected, Buffer.from(digest, 'hex'))) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    const event = req.body;
    if (event?.type !== 'applicantReviewed' || event.sandboxMode !== false ||
        event.testMode === true || event.applicantType !== 'individual' ||
        event.levelName !== 'stackaura-representative-kyc-live' ||
        event.reviewStatus !== 'completed' || event.reviewResult?.reviewAnswer !== 'GREEN' ||
        typeof event.externalUserId !== 'string') return;

    const now = new Date();
    await this.prisma.individualApprovalEmail.updateMany({
      where: { externalUserId: event.externalUserId, queuedAt: null },
      data: { queuedAt: now, nextAttemptAt: now },
    });
  }

  @Cron(CronExpression.EVERY_MINUTE, { waitForCompletion: true })
  async deliverPending() {
    const apiKey = process.env.SUPPORT_RESEND_API_KEY?.trim();
    const from = process.env.KYC_APPROVAL_FROM_EMAIL?.trim();
    if (!apiKey || !from) return;

    const now = new Date();
    const pending = await this.prisma.individualApprovalEmail.findMany({
      where: { nextAttemptAt: { lte: now }, sentAt: null },
      orderBy: { nextAttemptAt: 'asc' },
      take: 10,
      include: { membership: { select: { role: true, user: { select: { email: true, isActive: true } } } } },
    });
    for (const row of pending) {
      const firstAttemptAt = row.firstAttemptAt ?? now;
      const claimed = await this.prisma.individualApprovalEmail.updateMany({
        where: { externalUserId: row.externalUserId, nextAttemptAt: row.nextAttemptAt, sentAt: null },
        data: { firstAttemptAt, nextAttemptAt: new Date(Date.now() + claimDurationMs) },
      });
      if (claimed.count !== 1) continue;
      const where = { externalUserId: row.externalUserId };
      const { role, user } = row.membership;
      if (role !== 'OWNER' || !user.isActive || Date.now() - firstAttemptAt.getTime() >= retryWindowMs) {
        await this.prisma.individualApprovalEmail.update({ where, data: { nextAttemptAt: null } });
        if (role === 'OWNER' && user.isActive) this.logger.error('An approval email exhausted its retry window');
        continue;
      }

      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + apiKey,
            'Content-Type': 'application/json',
            'Idempotency-Key': 'individual-approval/' + row.externalUserId,
          },
          body: JSON.stringify({
            from,
            to: [user.email],
            subject: 'Your StackAura identity verification was approved',
            text: [
              'Your individual identity verification was approved.',
              'Sign in to StackAura to continue to Business Verification:',
              'https://www.stackaura.co.za/dashboard/verification/individual',
            ].join('\n\n'),
          }),
          signal: AbortSignal.timeout(10000),
          redirect: 'error',
        });
        if (!response.ok) throw new Error('Email provider rejected the request');
        await this.prisma.individualApprovalEmail.update({
          where, data: { sentAt: new Date(), nextAttemptAt: null },
        });
      } catch {
        this.logger.warn('Approval email delivery will be retried');
        await this.prisma.individualApprovalEmail.update({
          where, data: { nextAttemptAt: new Date(Date.now() + retryDelayMs) },
        });
      }
    }
  }
}

@Controller('webhooks/sumsub')
export class IndividualApprovalEmailController {
  constructor(private readonly email: IndividualApprovalEmailService) {}

  @Post('individual-approval')
  @HttpCode(204)
  async receive(@Req() req: RawBodyRequest<Request>) {
    await this.email.queueApproval(req);
  }
}
