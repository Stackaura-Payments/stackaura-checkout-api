import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
  UseGuards,
  UseFilters,
  Catch,
  type ExceptionFilter,
  type ArgumentsHost,
  ValidationPipe,
  ForbiddenException,
  UnauthorizedException,
  ServiceUnavailableException,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
import {
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import {
  SessionAuthGuard,
  type SessionRequest,
} from "../auth/session-auth.guard";
import { SkipApiKeyGuard } from "../auth/skip-api-key.decorator";
import { PrismaService } from "../prisma/prisma.service";
import { PaystackRefundService } from "../gateways/paystack-refund.service";
import {
  PaystackRefundLedger,
  originalPaystackMode,
  RefundLedgerError,
  type RefundReservation,
} from "../gateways/paystack-refund.ledger";

export class RefundRequestDto {
  @IsString() @MinLength(1) @MaxLength(128) paymentId!: string;
  @IsInt() @Min(1) @Max(2147483647) amountCents!: number;
}

@Catch(RefundLedgerError)
export class RefundLedgerExceptionFilter implements ExceptionFilter {
  catch(error: RefundLedgerError, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse()
      .status(error.statusCode)
      .json({ statusCode: error.statusCode, message: error.message });
  }
}

@SkipApiKeyGuard()
@UseGuards(SessionAuthGuard)
@UseFilters(RefundLedgerExceptionFilter)
@Controller("refunds/paystack")
export class RefundsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: PaystackRefundLedger,
    private readonly refunds: PaystackRefundService,
  ) {}

  private authorize(req: SessionRequest): string {
    const header = req.headers?.["x-stackaura-merchant-id"];
    const merchantId = typeof header === "string" ? header.trim() : "";
    const member = req.sessionAuth?.memberships.find(
      (m) => m.merchant.id === merchantId,
    );
    if (!merchantId || !member)
      throw new UnauthorizedException("Merchant access denied");
    if (!["OWNER", "ADMIN"].includes(member.role) || !member.merchant.isActive)
      throw new ForbiddenException("Refund access denied");
    return merchantId;
  }

  private sandboxOnly() {
    if (
      process.env.NODE_ENV === "production" ||
      process.env.PAYSTACK_REFUNDS_ENABLED !== "sandbox"
    )
      throw new ServiceUnavailableException("Refunds are disabled");
  }

  private publicRecord(row: RefundReservation) {
    return {
      id: row.id,
      paymentId: row.paymentId,
      amountCents: row.amountCents,
      currency: row.currency,
      testMode: row.testMode,
      state: row.state,
    };
  }

  @Post()
  async create(
    @Req() req: SessionRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Body(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    )
    body: RefundRequestDto,
  ) {
    const merchantId = this.authorize(req);
    this.sandboxOnly();
    if (!idempotencyKey?.trim() || idempotencyKey.length > 128)
      throw new BadRequestException("A stable idempotency-key is required");
    const payment = await this.prisma.payment.findFirst({
      where: { id: body.paymentId, merchantId },
      select: { rawGateway: true },
    });
    if (!payment) throw new NotFoundException("Payment not found");
    let testMode: boolean;
    try {
      testMode = originalPaystackMode(payment.rawGateway);
    } catch {
      throw new BadRequestException("Original payment mode is unavailable");
    }
    if (!testMode)
      throw new ForbiddenException(
        "Only original test payments may be refunded in sandbox",
      );
    const row = await this.refunds.prepare({
      merchantId,
      paymentId: body.paymentId,
      amountCents: body.amountCents,
      idempotencyKey,
      testMode,
      requestedByUserId: req.sessionAuth!.user.id,
    });
    await this.refunds.execute(merchantId, row.id);
    return this.publicRecord(await this.ledger.load(merchantId, row.id));
  }

  @Get(":id")
  async get(@Req() req: SessionRequest, @Param("id") id: string) {
    const merchantId = this.authorize(req);
    this.sandboxOnly();
    return this.publicRecord(await this.ledger.load(merchantId, id));
  }

  @Post(":id/reconcile")
  async reconcile(@Req() req: SessionRequest, @Param("id") id: string) {
    const merchantId = this.authorize(req);
    this.sandboxOnly();
    const row = await this.ledger.load(merchantId, id);
    if (!row.testMode)
      throw new ForbiddenException(
        "Only test refunds may be reconciled in sandbox",
      );
    await this.refunds.reconcile(merchantId, id);
    return this.publicRecord(await this.ledger.load(merchantId, id));
  }
}
