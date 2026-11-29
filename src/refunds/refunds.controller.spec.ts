import "reflect-metadata";
import { Test } from "@nestjs/testing";
import request from "supertest";
import cookieParser from "cookie-parser";
import { INestApplication } from "@nestjs/common";
import { AuthService } from "../auth/auth.service";
import { PrismaService } from "../prisma/prisma.service";
import {
  PaystackRefundLedger,
  RefundLedgerError,
} from "../gateways/paystack-refund.ledger";
import { PaystackRefundService } from "../gateways/paystack-refund.service";
import { RefundsController } from "./refunds.controller";

describe("Merchant refund HTTP authorization", () => {
  let app: INestApplication;
  const prepare = jest.fn();
  const execute = jest.fn();
  const load = jest.fn();
  const payment = jest.fn();
  const resolveSession = jest.fn();
  const beforeEnv = {
    node: process.env.NODE_ENV,
    flag: process.env.PAYSTACK_REFUNDS_ENABLED,
  };
  const row = {
    id: "r1",
    paymentId: "p1",
    merchantId: "m1",
    amountCents: 500,
    currency: "ZAR",
    testMode: true,
    state: "pending",
    transactionReference: "private-ref",
    providerRefundId: "private-id",
  };
  const send = (cookie = "owner") =>
    request(app.getHttpServer())
      .post("/refunds/paystack")
      .set("Cookie", `stackaura_session=${cookie}`)
      .set("x-stackaura-merchant-id", "m1")
      .set("idempotency-key", "same-refund")
      .send({ paymentId: "p1", amountCents: 500 });
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [RefundsController],
      providers: [
        { provide: AuthService, useValue: { resolveSession } },
        {
          provide: PrismaService,
          useValue: { payment: { findFirst: payment } },
        },
        { provide: PaystackRefundLedger, useValue: { load } },
        { provide: PaystackRefundService, useValue: { prepare, execute } },
      ],
    }).compile();
    app = module.createNestApplication();
    app.use(cookieParser());
    await app.listen(0, "127.0.0.1");
  });
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = "test";
    process.env.PAYSTACK_REFUNDS_ENABLED = "sandbox";
    resolveSession.mockImplementation(async (token) =>
      token === "none"
        ? null
        : {
            user: { id: "u1" },
            memberships:
              token === "other"
                ? []
                : [
                    {
                      role: token === "viewer" ? "VIEWER" : "OWNER",
                      merchant: { id: "m1", isActive: token !== "inactive" },
                    },
                  ],
          },
    );
    payment.mockResolvedValue({
      rawGateway: { paystack: { rawEvent: { data: { domain: "test" } } } },
    });
    prepare.mockResolvedValue(row);
    load.mockResolvedValue(row);
  });
  afterAll(async () => {
    await app.close();
    if (beforeEnv.node === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = beforeEnv.node;
    if (beforeEnv.flag === undefined)
      delete process.env.PAYSTACK_REFUNDS_ENABLED;
    else process.env.PAYSTACK_REFUNDS_ENABLED = beforeEnv.flag;
  });
  it("denies unauthenticated users", async () => {
    expect((await send("none")).status).toBe(401);
    expect(prepare).not.toHaveBeenCalled();
  });
  it("denies another merchant", async () => {
    expect((await send("other")).status).toBe(401);
    expect(prepare).not.toHaveBeenCalled();
  });
  it.each(["viewer", "inactive"])(
    "denies unauthorized membership %s",
    async (cookie) => {
      expect((await send(cookie)).status).toBe(403);
      expect(prepare).not.toHaveBeenCalled();
    },
  );
  it("stays disabled in production even with sandbox flag", async () => {
    process.env.NODE_ENV = "production";
    expect((await send()).status).toBe(503);
    expect(payment).not.toHaveBeenCalled();
  });
  it("stays disabled unless explicitly configured", async () => {
    delete process.env.PAYSTACK_REFUNDS_ENABLED;
    expect((await send()).status).toBe(503);
    expect(payment).not.toHaveBeenCalled();
  });
  it("rejects live original payments", async () => {
    payment.mockResolvedValue({
      rawGateway: { paystack: { rawEvent: { data: { domain: "live" } } } },
    });
    expect((await send()).status).toBe(403);
    expect(prepare).not.toHaveBeenCalled();
  });
  it("permits live refunds only with explicit production live configuration", async () => {
    process.env.NODE_ENV = "production";
    process.env.PAYSTACK_REFUNDS_ENABLED = "live";
    payment.mockResolvedValue({ rawGateway: { paystack: { rawEvent: { data: { domain: "live" } } } } });
    prepare.mockResolvedValueOnce({ ...row, testMode: false });
    load.mockResolvedValueOnce({ ...row, testMode: false });
    expect((await send()).status).toBe(201);
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ testMode: false, merchantId: "m1", requestedByUserId: "u1" }));
  });
  it("rejects test payments in live production", async () => {
    process.env.NODE_ENV = "production";
    process.env.PAYSTACK_REFUNDS_ENABLED = "live";
    expect((await send()).status).toBe(403);
    expect(prepare).not.toHaveBeenCalled();
  });
  it("does not permit live configuration outside production", async () => {
    process.env.PAYSTACK_REFUNDS_ENABLED = "live";
    expect((await send()).status).toBe(503);
    expect(prepare).not.toHaveBeenCalled();
  });
  it("derives identity and mode on the server and returns no provider metadata", async () => {
    const response = await send();
    expect(response.status).toBe(201);
    expect(prepare).toHaveBeenCalledWith({
      merchantId: "m1",
      paymentId: "p1",
      amountCents: 500,
      idempotencyKey: "same-refund",
      testMode: true,
      requestedByUserId: "u1",
    });
    expect(response.body).not.toHaveProperty("transactionReference");
    expect(response.body).not.toHaveProperty("providerRefundId");
  });
  it("returns a clear conflict for reused idempotency keys", async () => {
    prepare.mockRejectedValueOnce(
      new RefundLedgerError(
        "Idempotency key conflicts with refund request",
        409,
      ),
    );
    expect((await send()).status).toBe(409);
    expect(execute).not.toHaveBeenCalled();
  });
  it("rejects browser-supplied mode or merchant identity", async () => {
    const response = await request(app.getHttpServer())
      .post("/refunds/paystack")
      .set("Cookie", "stackaura_session=owner")
      .set("x-stackaura-merchant-id", "m1")
      .set("idempotency-key", "same")
      .send({
        paymentId: "p1",
        amountCents: 500,
        testMode: true,
        merchantId: "m2",
      });
    expect(response.status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });
  it("rejects fractional refund amounts", async () => {
    const response = await request(app.getHttpServer())
      .post("/refunds/paystack")
      .set("Cookie", "stackaura_session=owner")
      .set("x-stackaura-merchant-id", "m1")
      .set("idempotency-key", "same")
      .send({ paymentId: "p1", amountCents: 1.5 });
    expect(response.status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });
});
