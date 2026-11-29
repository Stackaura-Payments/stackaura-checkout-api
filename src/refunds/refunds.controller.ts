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
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiTags } from '@nestjs/swagger';
import {
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  SessionAuthGuard,
  type SessionRequest,
} from '../auth/session-auth.guard';
import { SkipApiKeyGuard } from '../auth/skip-api-key.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { PaystackRefundService } from '../gateways/paystack-refund.service';
import {
  PaystackRefundLedger,
  originalPaystackMode,
  RefundLedgerError,
  type RefundReservation,
} from '../gateways/paystack-refund.ledger';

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
@ApiTags('refunds')
@ApiHeader({
  name: 'x-stackaura-merchant-id',
  required: true,
  schema: { type: 'string', example: '3ef7de97-43f4-4598-8da5-2cde4097e6c8' },
})
@Controller('refunds/paystack')
export class RefundsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: PaystackRefundLedger,
    private readonly refunds: PaystackRefundService,
  ) {}

  private authorize(req: SessionRequest): string {
    const header = req.headers?.['x-stackaura-merchant-id'];
    const merchantId = typeof header === 'string' ? header.trim() : '';
    const member = req.sessionAuth?.memberships.find(
      (m) => m.merchant.id === merchantId,
    );
    if (!merchantId || !member)
      throw new UnauthorizedException('Merchant access denied');
    if (!['OWNER', 'ADMIN'].includes(member.role) || !member.merchant.isActive)
      throw new ForbiddenException('Refund access denied');
    return merchantId;
  }

  private enabledMode(): 'sandbox' | 'live' {
    const mode = process.env.PAYSTACK_REFUNDS_ENABLED;
    if (mode === 'sandbox' && process.env.NODE_ENV !== 'production') return mode;
    if (mode === 'live' && process.env.NODE_ENV === 'production') return mode;
    throw new ServiceUnavailableException('Refunds are disabled');
  }

  private requireMatchingMode(testMode: boolean) {
    const mode = this.enabledMode();
    if (testMode !== (mode === 'sandbox'))
      throw new ForbiddenException('Refund payment mode does not match enabled environment');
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

  @ApiHeader({
    name: 'idempotency-key',
    required: true,
    schema: { type: 'string', example: 'sa-refund-partial-20261129-01' },
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['paymentId', 'amountCents'],
      properties: {
        paymentId: {
          type: 'string',
          example: '84eb960f-7250-4c98-9e2b-3cd25766d009',
        },
        amountCents: {
          type: 'integer',
          minimum: 1,
          maximum: 2147483647,
          example: 400,
        },
      },
    },
  })
  @Post()
  async create(
    @Req() req: SessionRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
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
    this.enabledMode();
    if (!idempotencyKey?.trim() || idempotencyKey.length > 128)
      throw new BadRequestException('A stable idempotency-key is required');
    const payment = await this.prisma.payment.findFirst({
      where: { id: body.paymentId, merchantId },
      select: { rawGateway: true },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    let testMode: boolean;
    try {
      testMode = originalPaystackMode(payment.rawGateway);
    } catch {
      throw new BadRequestException('Original payment mode is unavailable');
    }
    this.requireMatchingMode(testMode);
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

  @Get(':id')
  async get(@Req() req: SessionRequest, @Param('id') id: string) {
    const merchantId = this.authorize(req);
    this.enabledMode();
    const row = await this.ledger.load(merchantId, id);
    this.requireMatchingMode(row.testMode);
    return this.publicRecord(row);
  }

  @Post(':id/reconcile')
  async reconcile(@Req() req: SessionRequest, @Param('id') id: string) {
    const merchantId = this.authorize(req);
    this.enabledMode();
    const row = await this.ledger.load(merchantId, id);
    this.requireMatchingMode(row.testMode);
    await this.refunds.reconcile(merchantId, id);
    return this.publicRecord(await this.ledger.load(merchantId, id));
  }
}
