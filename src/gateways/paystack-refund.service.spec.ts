import { PaystackRefundService } from "./paystack-refund.service";
const row = {
  version: 0,
  requestedByUserId: "u1",
  id: "r1",
  merchantId: "m1",
  paymentId: "p1",
  idempotencyKey: "one",
  transactionReference: "pay-1",
  refundReference: "sa_refund_one",
  amountCents: 500,
  currency: "ZAR",
  testMode: true,
  state: "unknown" as const,
  providerRefundId: null,
};
describe("Prepared refund lifecycle", () => {
  it("preserves unknown after ambiguous provider failure and records for reconciliation", async () => {
    const ledger = {
      record: jest.fn(),
      load: jest.fn().mockResolvedValue(row),
    };
    const client = {
      create: jest.fn().mockRejectedValue(new Error("timeout")),
    };
    const key = jest.fn().mockResolvedValue("sk_test_example");
    const service = new PaystackRefundService(
      ledger as any,
      client as any,
      key,
    );
    expect((await service.execute("m1", "r1")).state).toBe("unknown");
    expect(ledger.record).toHaveBeenCalledWith("m1", "r1", {
      state: "unknown",
      providerRefundId: null,
    });
    expect(key).toHaveBeenCalledWith("m1", true);
  });
  it("does not reissue already processed refunds", async () => {
    const key = jest.fn();
    const service = new PaystackRefundService(
      {
        load: jest.fn().mockResolvedValue({
          ...row,
          state: "processed",
          providerRefundId: "7",
        }),
      } as any,
      {} as any,
      key,
    );
    expect((await service.execute("m1", "r1")).state).toBe("processed");
    expect(key).not.toHaveBeenCalled();
  });
});
