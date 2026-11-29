import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { RefundState, RefundOutcome } from "./paystack-refund.client";

export class RefundLedgerError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 404 | 409,
  ) {
    super(message);
  }
}

export function originalPaystackMode(raw: unknown): boolean {
  const payload = raw as any;
  const domains = [
    payload?.paystack?.rawLookup?.data?.domain,
    payload?.paystack?.rawEvent?.data?.domain,
  ].filter((v) => v !== undefined && v !== null);
  if (
    !domains.length ||
    domains.some((v) => v !== domains[0]) ||
    !["test", "live"].includes(domains[0])
  )
    throw new RefundLedgerError(
      "Original payment mode cannot be established",
      400,
    );
  return domains[0] === "test";
}

export type RefundReservation = {
  version: number;
  id: string;
  merchantId: string;
  paymentId: string;
  idempotencyKey: string;
  requestedByUserId: string;
  transactionReference: string;
  refundReference: string;
  amountCents: number;
  currency: string;
  testMode: boolean;
  state: RefundState;
  providerRefundId: string | null;
};

// Uses an injected server-side pool. Migration is intentionally not applied automatically.
export class PaystackRefundLedger {
  constructor(private readonly pool: Pool) {}

  async load(merchantId: string, id: string): Promise<RefundReservation> {
    const row = (
      await this.pool.query<RefundReservation>(
        'SELECT * FROM "PaystackRefund" WHERE id=$1 AND "merchantId"=$2',
        [id, merchantId],
      )
    ).rows[0];
    if (!row) throw new RefundLedgerError("Refund not found", 404);
    return row;
  }

  async reserve(input: {
    merchantId: string;
    paymentId: string;
    idempotencyKey: string;
    requestedByUserId: string;
    amountCents: number;
    testMode: boolean;
  }): Promise<RefundReservation> {
    if (
      typeof input.testMode !== "boolean" ||
      !input.requestedByUserId ||
      !input.merchantId ||
      !input.paymentId ||
      !input.idempotencyKey?.trim() ||
      input.idempotencyKey.length > 128 ||
      !Number.isSafeInteger(input.amountCents) ||
      input.amountCents <= 0
    )
      throw new RefundLedgerError("Invalid refund reservation", 400);
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      // Serialize reservations across all partial refunds of the same payment.
      const payment = (
        await db.query(
          'SELECT * FROM "Payment" WHERE id=$1 AND "merchantId"=$2 FOR UPDATE',
          [input.paymentId, input.merchantId],
        )
      ).rows[0];
      if (
        !payment ||
        payment.gateway !== "PAYSTACK" ||
        payment.status !== "PAID"
      )
        throw new RefundLedgerError("Eligible merchant payment not found", 404);
      if (originalPaystackMode(payment.rawGateway) !== input.testMode)
        throw new RefundLedgerError(
          "Refund mode does not match original payment",
          400,
        );
      const existing = (
        await db.query<RefundReservation>(
          'SELECT * FROM "PaystackRefund" WHERE "merchantId"=$1 AND "idempotencyKey"=$2',
          [input.merchantId, input.idempotencyKey],
        )
      ).rows[0];
      if (existing) {
        if (
          existing.paymentId !== input.paymentId ||
          existing.amountCents !== input.amountCents ||
          existing.testMode !== input.testMode
        )
          throw new RefundLedgerError(
            "Idempotency key conflicts with refund request",
            409,
          );
        await db.query("COMMIT");
        return existing;
      }
      // All reservations retain their budget, including unknown or failed outcomes.
      // Releasing budget requires a separately reviewed reconciliation policy.
      const reserved = Number(
        (
          await db.query(
            'SELECT COALESCE(SUM("amountCents"),0) AS total FROM "PaystackRefund" WHERE "paymentId"=$1',
            [payment.id],
          )
        ).rows[0].total,
      );
      if (reserved + input.amountCents > payment.amountCents)
        throw new RefundLedgerError(
          "Refund exceeds remaining reserved balance",
          400,
        );
      const reference =
        "sa_rf_" +
        createHash("sha256")
          .update(JSON.stringify([input.merchantId, input.idempotencyKey]))
          .digest("hex")
          .slice(0, 48);
      const row = (
        await db.query<RefundReservation>(
          `INSERT INTO "PaystackRefund" (id,"merchantId","paymentId","idempotencyKey","transactionReference","refundReference","amountCents",currency,"testMode","requestedByUserId",state) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'unknown') RETURNING *`,
          [
            randomUUID(),
            input.merchantId,
            payment.id,
            input.idempotencyKey,
            payment.reference,
            reference,
            input.amountCents,
            payment.currency,
            input.testMode,
            input.requestedByUserId,
          ],
        )
      ).rows[0];
      await db.query("COMMIT");
      return row;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }

  async record(
    merchantId: string,
    id: string,
    outcome: RefundOutcome,
  ): Promise<void> {
    if (
      ![
        "pending",
        "processing",
        "needs_attention",
        "processed",
        "failed",
        "unknown",
      ].includes(outcome.state)
    )
      throw new RefundLedgerError("Invalid refund state", 400);
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      const row = (
        await db.query<RefundReservation>(
          'SELECT * FROM "PaystackRefund" WHERE id=$1 AND "merchantId"=$2 FOR UPDATE',
          [id, merchantId],
        )
      ).rows[0];
      if (!row) throw new RefundLedgerError("Refund not found", 404);
      if (
        row.providerRefundId &&
        outcome.providerRefundId &&
        row.providerRefundId !== outcome.providerRefundId
      )
        throw new RefundLedgerError("Provider refund identity changed", 409);
      // Delayed events or failed reconciliation must never undo a confirmed refund.
      const rank: Record<RefundState, number> = {
        unknown: 0,
        pending: 1,
        processing: 2,
        needs_attention: 2,
        failed: 3,
        processed: 4,
      };
      const state =
        rank[outcome.state] >= rank[row.state as RefundState]
          ? outcome.state
          : row.state;
      if (
        state !== row.state ||
        (!row.providerRefundId && outcome.providerRefundId)
      ) {
        const version = row.version + 1;
        await db.query(
          'UPDATE "PaystackRefund" SET state=$1,"providerRefundId"=COALESCE("providerRefundId",$2),version=$3,"updatedAt"=now() WHERE id=$4',
          [state, outcome.providerRefundId, version, id],
        );
        await db.query(
          `INSERT INTO "PaystackRefundOutbox" (id,"refundId","merchantId",version,payload) VALUES ($1,$2,$3,$4,$5::jsonb)`,
          [
            randomUUID(),
            id,
            merchantId,
            version,
            JSON.stringify({
              refundId: id,
              paymentId: row.paymentId,
              state,
              amountCents: row.amountCents,
              currency: row.currency,
              testMode: row.testMode,
            }),
          ],
        );
      }
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }
}
