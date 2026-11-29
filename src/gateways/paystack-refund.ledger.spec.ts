import { PaystackRefundLedger } from "./paystack-refund.ledger";
const input = {
  requestedByUserId: "u1",
  merchantId: "m1",
  paymentId: "p1",
  idempotencyKey: "refund-one",
  amountCents: 600,
  testMode: true,
};
const payment = {
  rawGateway: { paystack: { rawEvent: { data: { domain: "test" } } } },
  id: "p1",
  merchantId: "m1",
  reference: "pay-1",
  gateway: "PAYSTACK",
  status: "PAID",
  amountCents: 1000,
  currency: "ZAR",
};
function setup(existing: any = null, reserved = 0, row: any = null) {
  const query = jest.fn(async (sql: string, params?: any[]) => {
    if (sql.includes('FROM "Payment"')) return { rows: [payment] };
    if (sql.includes('"idempotencyKey"=$2'))
      return { rows: existing ? [existing] : [] };
    if (sql.includes("SUM(")) return { rows: [{ total: reserved }] };
    if (sql.startsWith('SELECT * FROM "PaystackRefund"'))
      return { rows: row ? [row] : [] };
    if (sql.startsWith('INSERT INTO "PaystackRefund"'))
      return { rows: [{ ...input, refundReference: params?.[5] }] };
    return { rows: [] };
  });
  const db = { query, release: jest.fn() };
  return {
    query,
    db,
    ledger: new PaystackRefundLedger({ connect: async () => db } as any),
  };
}
describe("Refund reservations and durable state", () => {
  it("locks the owning payment before reserving the budget", async () => {
    const { ledger, query, db } = setup();
    const row = await ledger.reserve(input);
    expect(query.mock.calls[1][0]).toContain('"merchantId"=$2 FOR UPDATE');
    expect(row.refundReference).toMatch(/^sa_rf_[a-f0-9]{48}$/);
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    expect(db.release).toHaveBeenCalled();
  });
  it("reuses identical requests without a second reservation", async () => {
    const existing = { ...input, id: "r1" };
    const { ledger, query } = setup(existing);
    expect(await ledger.reserve(input)).toEqual(existing);
    expect(query.mock.calls.some(([sql]) => sql.startsWith("INSERT"))).toBe(
      false,
    );
  });
  it("rejects an idempotency key reused for another amount", async () => {
    const { ledger } = setup({ ...input, amountCents: 500 });
    await expect(ledger.reserve(input)).rejects.toThrow("conflicts");
  });
  it("counts pending and unknown reservations against the refund budget", async () => {
    const { ledger, query } = setup(null, 500);
    await expect(ledger.reserve(input)).rejects.toThrow("remaining");
    expect(query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
  });
  it("does not regress a processed refund or emit another outbox event", async () => {
    const { ledger, query } = setup(null, 0, {
      ...input,
      id: "r1",
      state: "processed",
      providerRefundId: "7",
      version: 2,
    });
    await ledger.record("m1", "r1", {
      state: "pending",
      providerRefundId: "7",
    });
    expect(query.mock.calls.some(([sql]) => sql.startsWith("UPDATE"))).toBe(
      false,
    );
  });
  it("records a state change and event in one transaction", async () => {
    const { ledger, query } = setup(null, 0, {
      ...input,
      id: "r1",
      state: "pending",
      providerRefundId: "7",
      version: 2,
    });
    await ledger.record("m1", "r1", {
      state: "processed",
      providerRefundId: "7",
    });
    expect(
      query.mock.calls
        .find(([sql]) => sql.startsWith("UPDATE"))?.[1]
        ?.slice(0, 3),
    ).toEqual(["processed", "7", 3]);
    expect(
      query.mock.calls.some(([sql]) =>
        sql.startsWith('INSERT INTO "PaystackRefundOutbox"'),
      ),
    ).toBe(true);
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
  });
  it("rejects a changed provider refund identity", async () => {
    const { ledger } = setup(null, 0, {
      ...input,
      id: "r1",
      state: "pending",
      providerRefundId: "7",
      version: 2,
    });
    await expect(
      ledger.record("m1", "r1", { state: "processed", providerRefundId: "99" }),
    ).rejects.toThrow("identity");
  });
});
