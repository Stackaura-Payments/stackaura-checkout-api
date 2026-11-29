import {
  PaystackRefundClient,
  refundState,
  type RefundContext,
} from "./paystack-refund.client";
const ctx: RefundContext = {
  transactionReference: "payment-1",
  refundReference: "sa_refund_123",
  amountCents: 500,
  currency: "ZAR",
  secretKey: "sk_test_example",
  testMode: true,
};
const transaction = {
  id: 42,
  reference: "payment-1",
  status: "success",
  amount: 1000,
  currency: "ZAR",
  domain: "test",
};
const refund = {
  id: 7,
  reference: "sa_refund_123",
  transaction: 42,
  amount: 500,
  currency: "ZAR",
  domain: "test",
  status: "pending",
};
const response = (data: unknown, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => ({ status: status < 400, data }),
});
describe("Paystack refund transport", () => {
  it("sends exact partial amount and stable reference; queued is pending", async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(response(transaction))
      .mockResolvedValueOnce(response(refund));
    expect(await new PaystackRefundClient(request).create(ctx)).toEqual({
      state: "pending",
      providerRefundId: "7",
    });
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
      transaction: "payment-1",
      reference: "sa_refund_123",
      amount: 500,
      currency: "ZAR",
    });
  });
  it.each([
    { amountCents: 0 },
    { amountCents: 1.5 },
    { amountCents: Number.MAX_SAFE_INTEGER + 1 },
    { refundReference: "bad" },
    { secretKey: "" },
    { testMode: false },
  ])("rejects invalid context before network: %j", async (override) => {
    const request = jest.fn();
    await expect(
      new PaystackRefundClient(request).create({ ...ctx, ...override }),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it.each([
    { amount: 400 },
    { currency: "USD" },
    { domain: "live" },
    { reference: "other" },
    { status: "failed" },
    { status: "reversed" },
  ])("does not refund mismatched transaction: %j", async (override) => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(response({ ...transaction, ...override }));
    await expect(
      new PaystackRefundClient(request).create(ctx),
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("reconciles duplicate references without a second create", async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(response(transaction))
      .mockResolvedValueOnce(response(null, 409))
      .mockResolvedValueOnce(response(transaction))
      .mockResolvedValueOnce(response([{ ...refund, status: "processed" }]));
    expect((await new PaystackRefundClient(request).create(ctx)).state).toBe(
      "processed",
    );
    expect(
      request.mock.calls.filter((call) => call[1].method === "POST"),
    ).toHaveLength(1);
  });
  it("rejects a refund belonging to a different transaction", async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(response(transaction))
      .mockResolvedValueOnce(response({ ...refund, transaction: 99 }));
    await expect(new PaystackRefundClient(request).create(ctx)).rejects.toThrow(
      "reserved context",
    );
  });
  it("reconciles a processed refund after the transaction becomes reversed", async () => {
    const request = jest.fn()
      .mockResolvedValueOnce(response({ ...transaction, status: "reversed" }))
      .mockResolvedValueOnce(response([{ ...refund, status: "processed" }]));
    expect(await new PaystackRefundClient(request).reconcile(ctx)).toEqual({
      state: "processed", providerRefundId: "7",
    });
    expect(request.mock.calls.every((call) => call[1].method === "GET")).toBe(true);
  });
  it("does not infer a refund from reversal alone", async () => {
    const request = jest.fn()
      .mockResolvedValueOnce(response({ ...transaction, status: "reversed" }))
      .mockResolvedValueOnce(response([]));
    expect((await new PaystackRefundClient(request).reconcile(ctx)).state).toBe("unknown");
  });
  it.each([{ status: "failed" }, { currency: "USD" }, { domain: "live" }])(
    "rejects mismatched reconciliation transaction %j", async (override) => {
      const request = jest.fn().mockResolvedValueOnce(response({ ...transaction, ...override }));
      await expect(new PaystackRefundClient(request).reconcile(ctx)).rejects.toThrow();
      expect(request).toHaveBeenCalledTimes(1);
    },
  );
  it("keeps missing reconciliation unknown", async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(response(transaction))
      .mockResolvedValueOnce(response([]));
    expect((await new PaystackRefundClient(request).reconcile(ctx)).state).toBe(
      "unknown",
    );
  });
  it("propagates an ambiguous timeout for durable reconciliation", async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(response(transaction))
      .mockRejectedValueOnce(new Error("timeout"));
    await expect(new PaystackRefundClient(request).create(ctx)).rejects.toThrow(
      "timeout",
    );
  });
  it("maps needs attention without treating it as success", () => {
    expect(refundState("needs-attention")).toBe("needs_attention");
    expect(refundState("new-status")).toBe("unknown");
  });
});
