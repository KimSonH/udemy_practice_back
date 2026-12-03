import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  Req,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { PaymentsService } from './payments.service';
import { CreateOrderDto } from './dto/create-order.dto';
import JwtAuthenticationGuard from 'src/authentication/guard/jwt-authentication.guard';
import { RequestWithUser } from 'src/authentication/requestWithUser.interface';
import { GenerateSessionDto } from './dto/generate-session.dto';
import { CreateSepayPaymentDto } from './dto/create-sepay-payment.dto';
import { CreateTransactionDto } from './dto/create-transaction.dto';
import { WebhookGuard } from './guard/webhook.guard';
import { IpnGuard } from './guard/ipn.guard';
import { SepayIPNDto } from './dto/ipn.dto';
import { ApiBearerAuth, ApiBody, ApiSecurity } from '@nestjs/swagger';
import { PaymentOrdersService } from './payment-orders.service';
import { CreateSepayOrderDto } from './dto/create-sepay-order.dto';

@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly paymentOrdersService: PaymentOrdersService,
  ) {}

  /** Bank-transfer order: the server prices it, the client sends no amount. */
  @ApiBearerAuth()
  @UseGuards(JwtAuthenticationGuard)
  @Post('/orders/sepay')
  createSepayOrder(
    @Req() req: RequestWithUser,
    @Body() dto: CreateSepayOrderDto,
  ) {
    return this.paymentOrdersService.createSepayOrder(req.user.id, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthenticationGuard)
  @Get('/orders/:code')
  getOrderStatus(@Req() req: RequestWithUser, @Param('code') code: string) {
    return this.paymentOrdersService.getOrderStatus(req.user.id, code);
  }

  @UseGuards(JwtAuthenticationGuard)
  @Post('/orders')
  async orders(
    @Req() req: RequestWithUser,
    @Body() createOrderDto: CreateOrderDto,
  ) {
    const res = await this.paymentsService.createOrder(
      req.user,
      createOrderDto,
    );
    return res;
  }

  @UseGuards(JwtAuthenticationGuard)
  @Post('/orders/:orderID/capture')
  async captureOrder(
    @Req() req: RequestWithUser,
    @Param('orderID') orderID: string,
    @Body() { userCourseId }: { userCourseId: number },
  ) {
    const res = await this.paymentsService.captureOrder(
      orderID,
      userCourseId,
      req.user,
    );
    return res;
  }

  @Get('generate-session')
  async generateSession(@Query() query: GenerateSessionDto) {
    return this.paymentsService.generateLinkSession(query);
  }

  @Post('verify-session')
  async verifySession(@Body() body: { sessionId: string }) {
    const verify = await this.paymentsService.verifySession(body.sessionId);
    return await this.paymentsService.updateUserCourseWithStatus(
      verify,
      'completed',
    );
  }

  @Post('verify-session-success')
  async verifySessionSuccess(@Body() body: { sessionId: string }) {
    const verify = await this.paymentsService.verifySessionSuccess(
      body.sessionId,
    );
    return await this.paymentsService.getUserAndCourse(verify.userCourseId);
  }

  @UseGuards(JwtAuthenticationGuard)
  @Post('sepay/checkout')
  async createSepayCheckout(
    @Req() req: RequestWithUser,
    @Body() body: CreateSepayPaymentDto,
  ) {
    return this.paymentsService.createSepayCheckout(req.user, body);
  }

  @ApiSecurity('sepay-webhook')
  @ApiBody({
    schema: {
      example: {
        id: 900001,
        gateway: 'MSB',
        transactionDate: '2026-12-03 10:00:00',
        accountNumber: '04301010800418',
        code: null,
        content: 'UGXXXXXXXX chuyen khoan',
        transferType: 'in',
        transferAmount: 259740,
        accumulated: 0,
        subAccount: null,
        referenceCode: 'FT900001',
        description: '',
      },
    },
  })
  @Post('sepay/webhook')
  @UseGuards(WebhookGuard)
  async handleSepayWebhook(
    @Body() payload: CreateTransactionDto,
    @Res() res: Response,
  ) {
    // SePay counts the delivery as failed (and retries) unless the body is
    // exactly {"success": true}. Writing the response here skips the global
    // envelope interceptor; errors still go through the exception filter.
    const result = await this.paymentOrdersService.handleBankWebhook(payload);
    res.status(200).json(result);
  }

  @Post('sepay/ipn')
  @UseGuards(IpnGuard)
  async handleSepayIpn(@Body() payload: SepayIPNDto) {
    return this.paymentsService.handleSepayIpn(payload);
  }
}
