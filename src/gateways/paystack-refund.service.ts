import {
  PaystackRefundClient,
  type RefundContext,
  type RefundOutcome,
} from "./paystack-refund.client";
import {
  PaystackRefundLedger,
  type RefundReservation,
} from "./paystack-refund.ledger";

// Server-side lifecycle, exposed only through the sandbox-gated refund controller.
// Production execution and automatic reconciliation workers remain disabled.
export class PaystackRefundService {
  constructor(
    private readonly ledger: PaystackRefundLedger,
    private readonly client: PaystackRefundClient,
    private readonly merchantKey: (
      merchantId: string,
      testMode: boolean,
    ) => Promise<string>,
  ) {}

  async prepare(input: Parameters<PaystackRefundLedger["reserve"]>[0]) {
    return this.ledger.reserve(input);
  }

  // Reload the authorized merchant reservation instead of accepting caller-supplied amounts.
  async execute(merchantId: string, refundId: string): Promise<RefundOutcome> {
    return this.run(await this.ledger.load(merchantId, refundId), false);
  }

  async reconcile(
    merchantId: string,
    refundId: string,
  ): Promise<RefundOutcome> {
    return this.run(await this.ledger.load(merchantId, refundId), true);
  }

  private async run(
    row: RefundReservation,
    reconcile: boolean,
  ): Promise<RefundOutcome> {
    if (row.state === "processed")
      return { state: "processed", providerRefundId: row.providerRefundId };
    const ctx: RefundContext = {
      transactionReference: row.transactionReference,
      refundReference: row.refundReference,
      amountCents: row.amountCents,
      currency: row.currency,
      testMode: row.testMode,
      secretKey: await this.merchantKey(row.merchantId, row.testMode),
    };
    let outcome: RefundOutcome;
    try {
      outcome = await (reconcile
        ? this.client.reconcile(ctx)
        : this.client.create(ctx));
    } catch {
      // A timeout, malformed response, or provider error must not free the reservation.
      outcome = { state: "unknown", providerRefundId: row.providerRefundId };
    }
    await this.ledger.record(row.merchantId, row.id, outcome);
    return outcome;
  }
}
