import { Pool } from "pg";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PaystackRefundLedger } from "../gateways/paystack-refund.ledger";
import { PaystackRefundClient } from "../gateways/paystack-refund.client";
import { PaystackRefundService } from "../gateways/paystack-refund.service";

const url = process.env.REFUND_TEST_DATABASE_URL;
const isolated =
  url &&
  new URL(url).hostname === "127.0.0.1" &&
  new URL(url).port === "56439" &&
  new URL(url).username === "refund_test";
const run = isolated ? describe : describe.skip;
run("Refund lifecycle with disposable PostgreSQL", () => {
  let admin: Pool;
  let pool: Pool;
  let ledger: PaystackRefundLedger;
  const schema = "refund_test_" + randomUUID().replaceAll("-", "");
  const base = {
    merchantId: "m1",
    paymentId: "p1",
    requestedByUserId: "u1",
    testMode: true,
  };
  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new Pool({
      connectionString: url,
      max: 24,
      options: `-c search_path=${schema}`,
    });
    await pool.query(
      `CREATE TABLE "Merchant" (id TEXT PRIMARY KEY); CREATE TABLE "Payment" (id TEXT PRIMARY KEY,"merchantId" TEXT NOT NULL REFERENCES "Merchant"(id), reference TEXT NOT NULL UNIQUE, "amountCents" INTEGER NOT NULL, currency TEXT NOT NULL, status TEXT NOT NULL, gateway TEXT NOT NULL, "rawGateway" JSONB);`,
    );
    await pool.query(
      readFileSync(
        resolve(
          __dirname,
          "../../prisma/migrations/20261128023000_paystack_refund_ledger/migration.sql",
        ),
        "utf8",
      ),
    );
    ledger = new PaystackRefundLedger(pool);
  });
  beforeEach(async () => {
    await pool.query(
      'TRUNCATE "PaystackRefundOutbox","PaystackRefund","Payment","Merchant" CASCADE',
    );
    await pool.query(
      `INSERT INTO "Merchant" VALUES ('m1'),('m2'); INSERT INTO "Payment" VALUES ('p1','m1','pay-1',1000,'ZAR','PAID','PAYSTACK','{"paystack":{"rawEvent":{"data":{"domain":"test"}}}}');`,
    );
  });
  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    }
  });
  it("supports a full refund reservation and blocks further refund budget", async () => {
    const row = await ledger.reserve({
      ...base,
      idempotencyKey: "full",
      amountCents: 1000,
    });
    expect(row.amountCents).toBe(1000);
    await expect(
      ledger.reserve({ ...base, idempotencyKey: "extra", amountCents: 1 }),
    ).rejects.toThrow("remaining");
  });
  it("supports multiple partial refunds up to the original amount", async () => {
    await ledger.reserve({
      ...base,
      idempotencyKey: "part1",
      amountCents: 400,
    });
    await ledger.reserve({
      ...base,
      idempotencyKey: "part2",
      amountCents: 600,
    });
    expect(
      Number(
        (
          await pool.query(
            'SELECT SUM("amountCents") AS total FROM "PaystackRefund"',
          )
        ).rows[0].total,
      ),
    ).toBe(1000);
  });
  it("serializes 20 competing partial refund reservations without overspending", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        ledger.reserve({
          ...base,
          idempotencyKey: "concurrent-" + i,
          amountCents: 100,
        }),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(10);
    expect(
      Number(
        (
          await pool.query(
            'SELECT SUM("amountCents") AS total FROM "PaystackRefund"',
          )
        ).rows[0].total,
      ),
    ).toBe(1000);
  });
  it("deduplicates concurrent requests with the same key", async () => {
    const rows = await Promise.all(
      Array.from({ length: 12 }, () =>
        ledger.reserve({ ...base, idempotencyKey: "same", amountCents: 100 }),
      ),
    );
    expect(new Set(rows.map((r) => r.id)).size).toBe(1);
    expect(
      (await pool.query('SELECT * FROM "PaystackRefund"')).rows,
    ).toHaveLength(1);
  });
  it("rejects cross-merchant access and conflicting idempotency values", async () => {
    const row = await ledger.reserve({
      ...base,
      idempotencyKey: "same",
      amountCents: 100,
    });
    await expect(ledger.load("m2", row.id)).rejects.toThrow("not found");
    await expect(
      ledger.reserve({
        ...base,
        merchantId: "m2",
        idempotencyKey: "other",
        amountCents: 100,
      }),
    ).rejects.toThrow("not found");
    await expect(
      ledger.reserve({ ...base, idempotencyKey: "same", amountCents: 200 }),
    ).rejects.toThrow("conflicts");
  });
  it("rejects mode mismatch against the locked original payment", async () => {
    await expect(
      ledger.reserve({
        ...base,
        testMode: false,
        idempotencyKey: "mode",
        amountCents: 100,
      }),
    ).rejects.toThrow("mode");
  });
  it("preserves terminal state and emits one processed event across concurrent updates", async () => {
    const row = await ledger.reserve({
      ...base,
      idempotencyKey: "terminal",
      amountCents: 100,
    });
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        ledger.record("m1", row.id, {
          state: i % 2 ? "pending" : "processed",
          providerRefundId: "7",
        }),
      ),
    );
    expect((await ledger.load("m1", row.id)).state).toBe("processed");
    const events = (
      await pool.query(
        'SELECT payload FROM "PaystackRefundOutbox" WHERE "refundId"=$1',
        [row.id],
      )
    ).rows;
    expect(events.filter((e) => e.payload.state === "processed")).toHaveLength(
      1,
    );
  });
  it("rolls back state when outbox insertion fails", async () => {
    const row = await ledger.reserve({
      ...base,
      idempotencyKey: "atomic",
      amountCents: 100,
    });
    await pool.query(
      `CREATE FUNCTION fail_refund_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated outbox failure'; END $$; CREATE TRIGGER fail_refund_outbox BEFORE INSERT ON "PaystackRefundOutbox" FOR EACH ROW EXECUTE FUNCTION fail_refund_outbox();`,
    );
    try {
      await expect(
        ledger.record("m1", row.id, {
          state: "processed",
          providerRefundId: "7",
        }),
      ).rejects.toThrow("outbox failure");
      expect((await ledger.load("m1", row.id)).state).toBe("unknown");
    } finally {
      await pool.query(
        'DROP TRIGGER fail_refund_outbox ON "PaystackRefundOutbox"; DROP FUNCTION fail_refund_outbox()',
      );
    }
  });
  it("recovers accepted-but-timed-out refund using the same reference and persists provider outcome", async () => {
    let saved: any = null;
    let attempts = 0;
    const response = (data: any, status = 200) => ({
      ok: status < 400,
      status,
      json: async () => ({ status: status < 400, data }),
    });
    const provider = jest.fn(async (url: string, options: any) => {
      if (url.includes("/transaction/verify/"))
        return response({
          id: 42,
          status: "success",
          reference: "pay-1",
          currency: "ZAR",
          domain: "test",
          amount: 1000,
        });
      if (options.method === "POST") {
        attempts++;
        if (saved) return response(null, 409);
        saved = {
          id: 7,
          transaction: 42,
          reference: JSON.parse(options.body).reference,
          amount: 500,
          currency: "ZAR",
          domain: "test",
          status: "pending",
        };
        throw new Error("connection lost after provider acceptance");
      }
      return response(saved ? [saved] : []);
    });
    const service = new PaystackRefundService(
      ledger,
      new PaystackRefundClient(provider as any),
      async () => "sk_test_isolated",
    );
    const row = await service.prepare({
      ...base,
      idempotencyKey: "ambiguous",
      amountCents: 500,
    });
    await service.execute("m1", row.id);
    expect((await ledger.load("m1", row.id)).state).toBe("unknown");
    await service.execute("m1", row.id);
    expect((await ledger.load("m1", row.id)).state).toBe("pending");
    saved.status = "processed";
    await service.reconcile("m1", row.id);
    expect((await ledger.load("m1", row.id)).state).toBe("processed");
    await service.execute("m1", row.id);
    expect(attempts).toBe(2);
    expect(
      (await pool.query('SELECT * FROM "PaystackRefund"')).rows,
    ).toHaveLength(1);
  });
});
