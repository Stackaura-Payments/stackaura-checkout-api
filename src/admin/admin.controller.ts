import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  SessionAuthGuard,
  type SessionRequest,
} from '../auth/session-auth.guard';
import { AdminAccessGuard } from './admin-access.guard';
import { AdminService } from './admin.service';
import { BusinessReviewService } from './business-review.service';

@ApiTags('admin')
@Controller('admin')
@UseGuards(SessionAuthGuard, AdminAccessGuard)
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly businessReview: BusinessReviewService,
  ) {}

  @ApiOperation({ summary: 'Get internal Stackaura admin analytics overview' })
  @Get('overview')
  async getOverview() {
    return this.adminService.getOverview();
  }

  @Get('business-verification')
  @Header('Cache-Control', 'no-store')
  listBusinessReviews(
    @Req() req: SessionRequest,
    @Query('status') status = 'SUBMITTED',
    @Query('offset') offset = '0',
  ) {
    return this.businessReview.list(
      req.sessionAuth!.user.id,
      status,
      Number(offset),
    );
  }

  @Post('business-verification/:merchantId/decision')
  @Header('Cache-Control', 'no-store')
  decideBusinessReview(
    @Req() req: SessionRequest,
    @Param('merchantId') merchantId: string,
    @Body() body: unknown,
  ) {
    if (!req.is('application/json'))
      throw new BadRequestException('JSON content is required');
    return this.businessReview.decide(
      req.sessionAuth!.user.id,
      merchantId,
      body,
    );
  }
}
