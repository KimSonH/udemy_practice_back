import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import JwtAuthenticationGuard from 'src/authentication/guard/jwt-authentication.guard';
import JwtAdminAuthenticationGuard from 'src/authentication/guard/jwt-admin-authentication.guard';
import { RequestWithUser } from 'src/authentication/requestWithUser.interface';
import { InstructorGuard } from './instructor.guard';
import { InstructorPayoutsService } from './instructor-payouts.service';
import {
  DecidePaypalOrderDto,
  RecordPayoutDto,
  UpdatePayoutSettingsDto,
} from './dto/payouts.dto';

const ORDER_STATUSES = ['pending', 'completed', 'failed'] as const;

@ApiTags('Instructor')
@ApiBearerAuth()
@Controller('me/instructor')
@UseGuards(JwtAuthenticationGuard, InstructorGuard)
export class InstructorPayoutsMeController {
  constructor(private readonly payouts: InstructorPayoutsService) {}

  @ApiOperation({ summary: 'PayPal.me link and bank account for payouts' })
  @Get('payouts')
  settings(@Req() req: RequestWithUser) {
    return this.payouts.settings(req.user.id);
  }

  @Put('payouts')
  updateSettings(
    @Req() req: RequestWithUser,
    @Body() dto: UpdatePayoutSettingsDto,
  ) {
    return this.payouts.updateSettings(req.user.id, dto);
  }

  @ApiOperation({ summary: "PayPal orders on the instructor's courses" })
  @Get('paypal-orders')
  paypalOrders(@Req() req: RequestWithUser, @Query('status') status?: string) {
    const s = ORDER_STATUSES.find((x) => x === status) ?? 'pending';
    return this.payouts.paypalOrders(req.user.id, s);
  }

  @ApiOperation({
    summary: 'Confirm (grant the course) or reject a PayPal order',
  })
  @Put('paypal-orders/:id')
  decide(
    @Req() req: RequestWithUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecidePaypalOrderDto,
  ) {
    return this.payouts.decidePaypalOrder(req.user.id, id, dto.status);
  }
}

@ApiTags('Admin Instructors')
@ApiBearerAuth()
@Controller('admin/instructors')
@UseGuards(JwtAdminAuthenticationGuard)
export class InstructorPayoutsAdminController {
  constructor(private readonly payouts: InstructorPayoutsService) {}

  @ApiOperation({
    summary: 'What each instructor and the platform owe for a month',
  })
  @Get('settlements')
  settlements(@Query('month') month: string) {
    return this.payouts.settlements(month ?? '');
  }

  @Post(':userId/payouts')
  record(
    @Param('userId', ParseIntPipe) userId: number,
    @Body() dto: RecordPayoutDto,
  ) {
    return this.payouts.recordPayout(userId, dto);
  }

  @Delete(':userId/payouts/:month')
  remove(
    @Param('userId', ParseIntPipe) userId: number,
    @Param('month') month: string,
  ) {
    return this.payouts.removePayout(userId, month);
  }
}
