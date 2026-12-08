import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const profileSelect = {
  merchantId: true,
  legalName: true,
  registrationNumber: true,
  country: true,
  businessAddress: true,
  businessActivity: true,
  representativeName: true,
  status: true,
  submittedAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class BusinessReviewService {
  constructor(private readonly prisma: PrismaService) {}

  async requireReviewer(userId: string) {
    const ids = (process.env.STACKAURA_BUSINESS_REVIEWER_USER_IDS ?? '')
      .split(',')
      .map((id) => id.trim());
    const reviewer = await this.prisma.user.findFirst({
      where: {
        id: userId,
        isActive: true,
        ...(ids.includes(userId)
          ? {}
          : {
              externalIdentities: {
                some: { provider: { in: ['google', 'apple'] } },
              },
            }),
      },
      select: { id: true },
    });
    if (!reviewer)
      throw new ForbiddenException(
        'Business review requires a verified admin account',
      );
  }

  async list(userId: string, status: string, offset: number) {
    await this.requireReviewer(userId);
    if (
      !['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'ACTION_REQUIRED'].includes(
        status,
      ) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > 100_000
    ) {
      throw new BadRequestException('Invalid review queue filter');
    }
    const profiles = await this.prisma.businessVerification.findMany({
      where: { status },
      select: profileSelect,
      orderBy: [{ updatedAt: 'desc' }, { merchantId: 'asc' }],
      skip: offset,
      take: 26,
    });
    return { profiles: profiles.slice(0, 25), hasMore: profiles.length > 25 };
  }

  async decide(userId: string, merchantId: string, body: unknown) {
    await this.requireReviewer(userId);
    const input = body as {
      decision?: unknown;
      version?: unknown;
      reason?: unknown;
    } | null;
    const decision = input?.decision;
    const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
    const version =
      typeof input?.version === 'string' ? new Date(input.version) : null;
    if (
      (decision !== 'VERIFIED' && decision !== 'ACTION_REQUIRED') ||
      !reason ||
      reason.length > 500 ||
      !version ||
      !Number.isFinite(version.getTime())
    ) {
      throw new BadRequestException(
        'Provide a decision, the current profile version and a review reason',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const profile = await tx.businessVerification.findUnique({
        where: { merchantId },
        select: profileSelect,
      });
      const allowed =
        profile?.status === 'SUBMITTED' ||
        profile?.status === 'UNDER_REVIEW' ||
        (profile?.status === 'VERIFIED' && decision === 'ACTION_REQUIRED');
      if (
        !profile ||
        !allowed ||
        profile.updatedAt.getTime() !== version.getTime()
      ) {
        throw new ConflictException(
          'The profile changed or is no longer eligible for this decision',
        );
      }
      const result = await tx.businessVerification.updateMany({
        where: { merchantId, updatedAt: version, status: profile.status },
        data: { status: decision },
      });
      if (result.count !== 1)
        throw new ConflictException(
          'The profile changed. Reload before reviewing',
        );
      await tx.businessVerificationReview.create({
        data: {
          merchantId,
          reviewerUserId: userId,
          previousStatus: profile.status,
          decision,
          reason,
        },
      });
      return { status: decision };
    });
  }
}
