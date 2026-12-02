import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessVerificationController } from './business-verification.controller';
import { BusinessVerificationService } from './business-verification.service';

import { IndividualApprovalEmailController, IndividualApprovalEmailService } from './individual-approval-email';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [BusinessVerificationController, IndividualApprovalEmailController],
  providers: [BusinessVerificationService, IndividualApprovalEmailService],
})
export class BusinessVerificationModule {}
