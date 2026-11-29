import { Module, ServiceUnavailableException } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { PrismaModule } from "../prisma/prisma.module";
import { PrismaService } from "../prisma/prisma.service";
import { decryptStoredSecret } from "../security/secrets";
import { detectPaystackModeFromSecretKey } from "../gateways/paystack.config";
import { PaystackRefundClient } from "../gateways/paystack-refund.client";
import { PaystackRefundLedger } from "../gateways/paystack-refund.ledger";
import { PaystackRefundService } from "../gateways/paystack-refund.service";
import { RefundsController } from "./refunds.controller";

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [RefundsController],
  providers: [
    {
      provide: PaystackRefundLedger,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) =>
        new PaystackRefundLedger(prisma.refundDatabasePool()),
    },
    {
      provide: PaystackRefundClient,
      useFactory: () => new PaystackRefundClient(),
    },
    {
      provide: PaystackRefundService,
      inject: [PaystackRefundLedger, PaystackRefundClient, PrismaService],
      useFactory: (
        ledger: PaystackRefundLedger,
        client: PaystackRefundClient,
        prisma: PrismaService,
      ) =>
        new PaystackRefundService(
          ledger,
          client,
          async (merchantId, testMode) => {
            const merchant = await prisma.merchant.findUnique({
              where: { id: merchantId },
              select: { paystackSecretKey: true, isActive: true },
            });
            const key = decryptStoredSecret(merchant?.paystackSecretKey);
            if (
              !merchant?.isActive ||
              !key ||
              detectPaystackModeFromSecretKey(key) !== testMode
            )
              throw new ServiceUnavailableException(
                "Matching merchant Paystack credentials required",
              );
            return key;
          },
        ),
    },
  ],
})
export class RefundsModule {}
