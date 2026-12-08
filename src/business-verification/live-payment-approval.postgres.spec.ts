import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import cookieParser = require('cookie-parser');
import { AuthService } from '../auth/auth.service';
import { AdminController } from '../admin/admin.controller';
import { AdminService } from '../admin/admin.service';
import { BusinessReviewService } from '../admin/business-review.service';
import { CheckoutController } from '../checkout/checkout.controller';
import { GatewayRegistry } from '../gateways/gateway.registry';
import { OzowGateway } from '../gateways/ozow.gateway';
import { PaystackGateway } from '../gateways/paystack.gateway';
import { YocoGateway } from '../gateways/yoco.gateway';
import { MerchantsService } from '../merchants/merchants.service';
import { PaymentsController } from '../payments/payments.controller';
import { PaymentsService } from '../payments/payments.service';
import { PrismaService } from '../prisma/prisma.service';
import { RoutingEngine } from '../routing/routing.engine';
import { externalUserId } from './sumsub-sandbox';

const stagingUrl =
  'postgresql://approval_staging@127.0.0.1:56440/postgres?schema=public';
const run = process.env.DATABASE_URL === stagingUrl ? describe : describe.skip;

run('Live payment approval in isolated PostgreSQL staging', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let merchants: MerchantsService;
  const redirect = jest.fn(async () => ({
    redirectUrl: 'https://gateway.invalid/checkout',
  }));
  const env = process.env;

  beforeAll(async () => {
    process.env = {
      ...env,
      SUMSUB_LIVE_APP_TOKEN: 'local-stub',
      SUMSUB_LIVE_SECRET_KEY: 'local-stub',
      SESSION_SECRET: 'isolated-staging-session-secret',
      SESSION_COOKIE_NAME: 'stackaura_session',
    };
    delete process.env.API_KEY_ENV;
    const module = await Test.createTestingModule({
      controllers: [PaymentsController, CheckoutController, AdminController],
      providers: [
        PrismaService,
        PaymentsService,
        MerchantsService,
        RoutingEngine,
        AuthService,
        AdminService,
        BusinessReviewService,
        {
          provide: GatewayRegistry,
          useValue: { get: () => ({ createPayment: redirect }) },
        },
        { provide: OzowGateway, useValue: {} },
        { provide: PaystackGateway, useValue: {} },
        { provide: YocoGateway, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
    merchants = app.get(MerchantsService);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await app?.close();
    process.env = env;
  });

  it('rejects no approval and either approval alone, allows both, and blocks checkout after revocation', async () => {
    const email = `approval-${randomUUID()}@example.test`;
    const owner = await prisma.user.create({ data: { email } });
    const merchant = await prisma.merchant.create({
      data: {
        name: 'Local approval test',
        email,
        isActive: true,
        paystackSecretKey: 'sk_live_staging_stub',
        paystackTestMode: false,
        gatewayOrder: ['PAYSTACK'],
        memberships: { create: { userId: owner.id, role: 'OWNER' } },
      },
    });
    const applicantId = externalUserId(merchant.id, `live:${owner.id}`);
    let identity = 'RED';
    const sumsub = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async (input) => {
        const url = new URL(String(input));
        expect(url.origin).toBe('https://api.sumsub.com');
        expect(decodeURIComponent(url.pathname)).toContain(applicantId);
        return Response.json({
          externalUserId: applicantId,
          review: {
            levelName: 'stackaura-representative-kyc-live',
            reviewStatus: 'completed',
            reviewResult: { reviewAnswer: identity },
          },
        });
      });
    const { apiKey } = await merchants.createApiKey(
      merchant.id,
      'staging',
      'test',
    );
    const pay = (key = apiKey) =>
      request(app.getHttpServer())
        .post('/v1/payments')
        .set('Authorization', `Bearer ${key}`)
        .send({
          amountCents: 100,
          gateway: 'PAYSTACK',
          customerEmail: 'buyer@example.test',
        });
    const expectBlocked = async () => {
      await expect(
        merchants.createApiKey(merchant.id, 'live', 'live'),
      ).rejects.toMatchObject({ status: 403 });
      await pay().expect(403);
      expect(redirect).not.toHaveBeenCalled();
      expect(
        await prisma.payment.count({ where: { merchantId: merchant.id } }),
      ).toBe(0);
    };

    await expectBlocked();
    expect(sumsub).not.toHaveBeenCalled();
    identity = 'GREEN';
    await expectBlocked();
    await prisma.businessVerification.create({
      data: {
        merchantId: merchant.id,
        status: 'SUBMITTED',
        legalName: 'Test',
        registrationNumber: 'TEST',
        country: 'ZA',
        businessAddress: 'Test',
        businessActivity: 'Test',
        representativeName: 'Test',
      },
    });
    await expectBlocked();
    await prisma.businessVerification.update({
      where: { merchantId: merchant.id },
      data: { status: 'VERIFIED' },
    });
    identity = 'RED';
    await expectBlocked();
    identity = 'GREEN';
    const live = await merchants.createApiKey(merchant.id, 'approved', 'live');
    expect(live.apiKey).toMatch(/^ck_live_/);
    await pay(live.apiKey).expect(201);
    expect(redirect).toHaveBeenCalledTimes(1);
    const payment = await prisma.payment.findFirstOrThrow({
      where: { merchantId: merchant.id },
    });
    identity = 'RED';
    await pay(live.apiKey).expect(403);
    await request(app.getHttpServer())
      .post(`/v1/checkout/${payment.checkoutToken}/continue`)
      .send({ gateway: 'PAYSTACK' })
      .expect(403);
    expect(redirect).toHaveBeenCalledTimes(1);
    await prisma.merchant.update({
      where: { id: merchant.id },
      data: {
        paystackSecretKey: 'sk_test_staging_stub',
        paystackTestMode: true,
      },
    });
    await request(app.getHttpServer())
      .post(`/v1/checkout/${payment.checkoutToken}/continue`)
      .send({ gateway: 'PAYSTACK' })
      .expect(403);
    await pay().expect(201);
    expect(redirect).toHaveBeenCalledTimes(2);
  });

  it('limits review to trusted admins, audits decisions and rejects stale review forms', async () => {
    const suffix = randomUUID();
    const email = `reviewer-${suffix}@example.test`;
    const reviewer = await prisma.user.create({ data: { email } });
    const merchantUser = await prisma.user.create({
      data: { email: `owner-${suffix}@example.test` },
    });
    const merchant = await prisma.merchant.create({
      data: { name: 'Review test', email: merchantUser.email },
    });
    const profile = await prisma.businessVerification.create({
      data: {
        merchantId: merchant.id,
        status: 'SUBMITTED',
        legalName: 'Review test',
        registrationNumber: 'STAGING',
        country: 'ZA',
        businessAddress: 'Test',
        businessActivity: 'Test',
        representativeName: 'Test',
      },
    });
    process.env.STACKAURA_ADMIN_EMAILS = `${reviewer.email},${merchantUser.email}`;
    process.env.STACKAURA_BUSINESS_REVIEWER_USER_IDS = reviewer.id;
    const cookie = (userId: string) =>
      `stackaura_session=${app.get(AuthService).createSession(userId).sessionToken}`;
    const endpoint = '/v1/admin/business-verification';
    await request(app.getHttpServer()).get(endpoint).expect(401);
    await request(app.getHttpServer())
      .get(endpoint)
      .set('Cookie', cookie(merchantUser.id))
      .expect(403);
    await request(app.getHttpServer())
      .get(endpoint)
      .set('Cookie', cookie(reviewer.id))
      .expect(200);
    const decide = (decision: string, version: Date, userId = reviewer.id) =>
      request(app.getHttpServer())
        .post(`${endpoint}/${merchant.id}/decision`)
        .set('Cookie', cookie(userId))
        .send({
          decision,
          version: version.toISOString(),
          reason: 'Reviewed in isolated staging',
        });
    await decide('VERIFIED', profile.updatedAt, merchantUser.id).expect(403);
    await decide('VERIFIED', profile.updatedAt).expect(201);
    await decide('ACTION_REQUIRED', profile.updatedAt).expect(409);
    const approved = await prisma.businessVerification.findUniqueOrThrow({
      where: { merchantId: merchant.id },
    });
    await decide('ACTION_REQUIRED', approved.updatedAt).expect(201);
    expect(
      await prisma.businessVerificationReview.findMany({
        where: { merchantId: merchant.id },
        select: { decision: true, reviewerUserId: true },
      }),
    ).toEqual(
      expect.arrayContaining([
        { decision: 'VERIFIED', reviewerUserId: reviewer.id },
        { decision: 'ACTION_REQUIRED', reviewerUserId: reviewer.id },
      ]),
    );
  });
});
