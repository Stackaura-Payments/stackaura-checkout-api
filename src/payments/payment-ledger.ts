import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

export type PaymentLedgerInput = {
  merchantId: string; amountCents: number; currency: string;
  platformFeeCents: number; merchantNetCents: number;
  paymentIntentId?: string | null; paymentId?: string | null;
  description?: string | null;
};

// Informational payment accounting; these entries do not represent custody or settlement.
export async function postPaymentLedger(pool: Pool, input: PaymentLedgerInput) {
  if (!input.paymentId && !input.paymentIntentId) throw new Error('Payment identity required');
  if (!/^[A-Z]{3}$/.test(input.currency) ||
      ![input.amountCents, input.platformFeeCents, input.merchantNetCents].every(Number.isSafeInteger) ||
      input.amountCents <= 0 || input.platformFeeCents < 0 || input.merchantNetCents < 0 ||
      input.platformFeeCents + input.merchantNetCents !== input.amountCents) {
    throw new Error('Invalid balanced payment ledger amounts');
  }
  const expected = [
    { account: 'CUSTOMER_FUNDS', direction: 'DEBIT', amountCents: input.amountCents, description: input.description ?? 'Customer payment received' },
    { account: 'MERCHANT_BALANCE', direction: 'CREDIT', amountCents: input.merchantNetCents, description: 'Merchant balance credited' },
    ...(input.platformFeeCents > 0 ? [{ account: 'PLATFORM_FEES', direction: 'CREDIT', amountCents: input.platformFeeCents, description: 'Stackaura platform fee' }] : []),
  ];
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    // Serialize both duplicate posting and running balances for one merchant/currency.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      ['payment-ledger:' + input.merchantId + ':' + input.currency]);
    if (input.paymentId) {
      const p = (await db.query('SELECT * FROM "Payment" WHERE id=$1 AND "merchantId"=$2 FOR SHARE', [input.paymentId, input.merchantId])).rows[0];
      if (!p || p.status !== 'PAID' || p.amountCents !== input.amountCents || p.currency !== input.currency ||
          p.platformFeeCents !== input.platformFeeCents || p.merchantNetCents !== input.merchantNetCents) {
        throw new Error('Paid payment does not match ledger context');
      }
    }
    const existing = (await db.query(
      'SELECT * FROM "LedgerEntry" WHERE "merchantId"=$1 AND (( $2::text IS NOT NULL AND "paymentId"=$2 ) OR ( $2::text IS NULL AND "paymentIntentId"=$3 )) ORDER BY "createdAt",id',
      [input.merchantId, input.paymentId ?? null, input.paymentIntentId ?? null],
    )).rows;
    if (existing.length) {
      if (existing.length !== expected.length || expected.some(e => existing.filter(r =>
        r.account === e.account && r.direction === e.direction && r.amountCents === e.amountCents && r.currency === input.currency).length !== 1)) {
        throw new Error('Existing payment ledger requires review');
      }
      await db.query('COMMIT');
      return existing;
    }
    const entries: any[] = [];
    for (const entry of expected) {
      const balance = Number((await db.query(
        'SELECT COALESCE(SUM(CASE WHEN direction=\'CREDIT\' THEN "amountCents" ELSE -"amountCents" END),0) AS balance FROM "LedgerEntry" WHERE "merchantId"=$1 AND currency=$2 AND account=$3::"LedgerAccount"',
        [input.merchantId, input.currency, entry.account],
      )).rows[0].balance) + (entry.direction === 'CREDIT' ? entry.amountCents : -entry.amountCents);
      entries.push((await db.query(
        'INSERT INTO "LedgerEntry" (id,"merchantId","paymentId","paymentIntentId",account,direction,"amountCents",currency,"balanceAfter",description) VALUES ($1,$2,$3,$4,$5::"LedgerAccount",$6::"LedgerDirection",$7,$8,$9,$10) RETURNING *',
        [randomUUID(), input.merchantId, input.paymentId ?? null, input.paymentIntentId ?? null, entry.account, entry.direction, entry.amountCents, input.currency, balance, entry.description],
      )).rows[0]);
    }
    await db.query('COMMIT');
    return entries;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally { db.release(); }
}
