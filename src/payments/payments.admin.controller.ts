import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import JwtAdminAuthenticationGuard from 'src/authentication/guard/jwt-admin-authentication.guard';
import { PaymentOrdersService } from './payment-orders.service';
import {
  AdminSepayOrdersQuery,
  ConfirmSepayOrderDto,
} from './dto/admin-sepay.dto';

/** Reconciling SePay bank transfers the webhook could not settle on its own. */
@ApiTags('Admin Payments')
@ApiBearerAuth()
@Controller('admin/payments')
@UseGuards(JwtAdminAuthenticationGuard)
export class PaymentsAdminController {
  constructor(private readonly paymentOrders: PaymentOrdersService) {}

  @ApiOperation({
    summary: 'SePay orders in one status (default needs_review)',
  })
  @Get('orders')
  listOrders(@Query() query: AdminSepayOrdersQuery) {
    return this.paymentOrders.listOrdersForAdmin(
      query.status ?? 'needs_review',
    );
  }

  @ApiOperation({ summary: 'Incoming transfers no order claimed' })
  @Get('unmatched-transactions')
  listUnmatched() {
    return this.paymentOrders.listUnmatchedTransactions();
  }

  @ApiOperation({
    summary: 'Mark an order paid and grant the course',
    description: 'Pass sepayId to link a transfer when the order has none yet.',
  })
  @Post('orders/:code/confirm')
  confirm(@Param('code') code: string, @Body() body: ConfirmSepayOrderDto) {
    return this.paymentOrders.confirmByAdmin(code, body.sepayId);
  }
}
