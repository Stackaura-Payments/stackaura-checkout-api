import { Pool } from 'pg';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { postPaymentLedger } from './payment-ledger';
const url = process.env.REFUND_TEST_DATABASE_URL;
const isolated = url && new URL(url).hostname === '127.0.0.1' && new URL(url).port === '56439' && new URL(url).username === 'refund_test';
(isolated ? describe : describe.skip)('Payment ledger with disposable PostgreSQL', () => {
  let admin: Pool, pool: Pool;
  const schema = 'payment_ledger_' + randomUUID().replaceAll('-', '');
  const input = { merchantId: 'm1', paymentId: 'p1', amountCents: 1000, currency: 'ZAR', platformFeeCents: 100, merchantNetCents: 900 };
  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new Pool({ connectionString: url, max: 24, options: `-c search_path=${schema}` });
    await pool.query('CREATE TABLE "Merchant" (id TEXT PRIMARY KEY); CREATE TABLE "Payment" (id TEXT PRIMARY KEY, "merchantId" TEXT NOT NULL, status TEXT NOT NULL, "amountCents" INT NOT NULL, currency TEXT NOT NULL, "platformFeeCents" INT NOT NULL, "merchantNetCents" INT NOT NULL)');
    await pool.query(readFileSync(resolve(__dirname, '../../prisma/migrations/20261129104500_payment_ledger/migration.sql'), 'utf8'));
  });
  beforeEach(async () => {
    await pool.query('TRUNCATE "LedgerEntry","Payment","Merchant" CASCADE');
    await pool.query(`INSERT INTO "Merchant" VALUES ('m1'),('m2'); INSERT INTO "Payment" VALUES ('p1','m1','PAID',1000,'ZAR',100,900),('p2','m1','PAID',1000,'USD',100,900),('p3','m1','PAID',1000,'ZAR',100,900)`);
  });
  afterAll(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  it('keeps owner access while enabling server-only table row security', async () => {
    // The release migration also covers refund/idempotency tables created by their own migrations.
    await pool.query('CREATE TABLE "PaystackRefund" (id TEXT); CREATE TABLE "PaystackRefundOutbox" (id TEXT); CREATE TABLE "IdempotencyKey" (id TEXT)');
    try {
      await pool.query(readFileSync(resolve(__dirname, '../../prisma/migrations/20261129122000_refund_server_only_access/migration.sql'), 'utf8'));
      const r = await pool.query(`SELECT relrowsecurity FROM pg_class WHERE oid='"LedgerEntry"'::regclass`);
      expect(r.rows[0].relrowsecurity).toBe(true);
      expect(await postPaymentLedger(pool,input)).toHaveLength(3);
    } finally { await pool.query('DROP TABLE "PaystackRefund", "PaystackRefundOutbox", "IdempotencyKey"'); }
  });
  it('balances payment debit, merchant credit and fee credit', async () => {
    const rows = await postPaymentLedger(pool, input);
    expect(rows).toHaveLength(3);
    expect(rows.reduce((n,r) => n + (r.direction === 'CREDIT' ? r.amountCents : -r.amountCents), 0)).toBe(0);
  });
  it('deduplicates 12 concurrent posts and stable retries', async () => {
    const results = await Promise.all(Array.from({length:12}, () => postPaymentLedger(pool, input)));
    expect((await pool.query('SELECT * FROM "LedgerEntry"')).rows).toHaveLength(3);
    expect(new Set(results.flat().map(r=>r.id)).size).toBe(3);
    expect((await postPaymentLedger(pool,input)).map(r=>r.id).sort()).toEqual(results[0].map(r=>r.id).sort());
  });
  it('isolates currency balances and serializes different payments', async () => {
    await postPaymentLedger(pool,input);
    const usd = await postPaymentLedger(pool,{...input,paymentId:'p2',currency:'USD'});
    expect(usd.find(r=>r.account==='MERCHANT_BALANCE').balanceAfter).toBe(900);
    const zar = await postPaymentLedger(pool,{...input,paymentId:'p3'});
    expect(zar.find(r=>r.account==='MERCHANT_BALANCE').balanceAfter).toBe(1800);
  });
  it('rejects another merchant and non-paid payments', async () => {
    await expect(postPaymentLedger(pool,{...input,merchantId:'m2'})).rejects.toThrow('context');
    await pool.query(`UPDATE "Payment" SET status='CREATED' WHERE id='p1'`);
    await expect(postPaymentLedger(pool,input)).rejects.toThrow('context');
    expect((await pool.query('SELECT * FROM "LedgerEntry"')).rows).toHaveLength(0);
  });
  it('rejects incomplete existing postings rather than silently declaring success', async () => {
    await postPaymentLedger(pool,input);
    await pool.query(`DELETE FROM "LedgerEntry" WHERE account='PLATFORM_FEES'`);
    await expect(postPaymentLedger(pool,input)).rejects.toThrow('requires review');
  });
  it('rolls back all entries after a mid-posting failure', async () => {
    await pool.query(`CREATE FUNCTION fail_credit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.direction='CREDIT' THEN RAISE EXCEPTION 'simulated failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_credit BEFORE INSERT ON "LedgerEntry" FOR EACH ROW EXECUTE FUNCTION fail_credit()`);
    try { await expect(postPaymentLedger(pool,input)).rejects.toThrow('simulated failure'); expect((await pool.query('SELECT * FROM "LedgerEntry"')).rows).toHaveLength(0); }
    finally { await pool.query('DROP TRIGGER fail_credit ON "LedgerEntry"; DROP FUNCTION fail_credit()'); }
  });
});
