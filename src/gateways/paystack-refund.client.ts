import {
  assertPaystackConfigConsistency,
  resolvePaystackConfig,
} from "./paystack.config";

export type RefundState =
  | "pending"
  | "processing"
  | "needs_attention"
  | "processed"
  | "failed"
  | "unknown";
export type RefundContext = {
  transactionReference: string;
  refundReference: string;
  amountCents: number;
  currency: string;
  secretKey: string;
  testMode: boolean;
};
export type RefundOutcome = {
  state: RefundState;
  providerRefundId: string | null;
};

export function refundState(value: unknown): RefundState {
  const state =
    typeof value === "string" ? value.toLowerCase().replaceAll("-", "_") : "";
  return [
    "pending",
    "processing",
    "needs_attention",
    "processed",
    "failed",
  ].includes(state)
    ? (state as RefundState)
    : "unknown";
}

// Server-only transport. Context must come from an authorized, reserved ledger record.
// No environment-key fallback: each request is bound to the owning merchant's credentials.
export class PaystackRefundClient {
  constructor(private readonly request: typeof fetch = fetch) {}

  async reconcile(ctx: RefundContext): Promise<RefundOutcome> {
    this.validate(ctx);
    const transactionId = await this.verifyTransaction(ctx, true);
    const response = await this.call(
      `/refund?reference=${encodeURIComponent(ctx.refundReference)}`,
      ctx,
    );
    const rows = Array.isArray(response.data) ? response.data : [];
    const matches = rows.filter(
      (row: any) =>
        typeof row?.reference === "string" &&
        row.reference.toLowerCase() === ctx.refundReference.toLowerCase(),
    );
    if (matches.length !== 1)
      return { state: "unknown", providerRefundId: null };
    return this.outcome(matches[0], ctx, transactionId);
  }

  async create(ctx: RefundContext): Promise<RefundOutcome> {
    this.validate(ctx);
    const transactionId = await this.verifyTransaction(ctx);
    const response = await this.request("https://api.paystack.co/refund", {
      method: "POST",
      headers: this.headers(ctx),
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        transaction: ctx.transactionReference,
        reference: ctx.refundReference,
        amount: ctx.amountCents,
        currency: ctx.currency,
      }),
    });
    // A conflict means the original attempt may have been accepted. Never mint a new reference.
    if (response.status === 409) return this.reconcile(ctx);
    const payload = (await response.json()) as any;
    if (!response.ok || payload?.status !== true)
      throw new Error("Paystack refund result requires reconciliation");
    return this.outcome(payload.data, ctx, transactionId);
  }

  private validate(ctx: RefundContext) {
    if (!ctx.secretKey?.trim())
      throw new Error("Merchant Paystack credentials required");
    if (
      !ctx.transactionReference?.trim() ||
      !/^[A-Za-z0-9_-]{8,64}$/.test(ctx.refundReference)
    )
      throw new Error("Invalid refund reference");
    if (!Number.isSafeInteger(ctx.amountCents) || ctx.amountCents <= 0)
      throw new Error("Refund amount must be positive integer subunits");
    if (!/^[A-Z]{3}$/.test(ctx.currency)) throw new Error("Invalid currency");
    assertPaystackConfigConsistency(
      resolvePaystackConfig({
        paystackSecretKey: ctx.secretKey,
        paystackTestMode: ctx.testMode,
      }),
    );
  }

  private headers(ctx: RefundContext) {
    return {
      Authorization: `Bearer ${ctx.secretKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  private async call(path: string, ctx: RefundContext) {
    const response = await this.request(`https://api.paystack.co${path}`, {
      method: "GET",
      headers: this.headers(ctx),
      signal: AbortSignal.timeout(10_000),
    });
    const payload = (await response.json()) as any;
    if (!response.ok || payload?.status !== true)
      throw new Error("Paystack verification unavailable");
    return payload;
  }

  private async verifyTransaction(
    ctx: RefundContext,
    reconciling = false,
  ): Promise<string> {
    const { data } = await this.call(
      `/transaction/verify/${encodeURIComponent(ctx.transactionReference)}`,
      ctx,
    );
    if (
      !data ||
      // Reversed can mean a refund or chargeback; only the matched refund below
      // can establish completion. Creation still requires a successful payment.
      (data.status !== "success" && !(reconciling && data.status === "reversed")) ||
      data.reference !== ctx.transactionReference ||
      data.currency !== ctx.currency ||
      data.domain !== (ctx.testMode ? "test" : "live") ||
      !Number.isSafeInteger(data.amount) ||
      data.amount < ctx.amountCents ||
      !data.id
    ) {
      throw new Error("Paystack transaction does not match refund context");
    }
    return String(data.id);
  }

  private outcome(
    data: any,
    ctx: RefundContext,
    transactionId: string,
  ): RefundOutcome {
    const returnedTransaction =
      typeof data?.transaction === "object"
        ? data.transaction?.id
        : data?.transaction;
    if (
      !data ||
      data.reference?.toLowerCase() !== ctx.refundReference.toLowerCase() ||
      data.amount !== ctx.amountCents ||
      data.currency !== ctx.currency ||
      data.domain !== (ctx.testMode ? "test" : "live") ||
      String(returnedTransaction) !== transactionId ||
      !data.id
    ) {
      throw new Error("Paystack refund does not match reserved context");
    }
    return {
      state: refundState(data.status),
      providerRefundId: String(data.id),
    };
  }
}
