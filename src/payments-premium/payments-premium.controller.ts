import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import JwtAuthenticationGuard from 'src/authentication/guard/jwt-authentication.guard';
import { RequestWithUser } from 'src/authentication/requestWithUser.interface';
import { PaymentsPremiumService } from './payments-premium.service';
import { RequestPremiumDto } from './dto/create-order-premium.dto';

@ApiTags('Payment Premium Accounts')
@Controller('payments-premium')
export class PaymentsPremiumController {
  constructor(
    private readonly paymentsPremiumService: PaymentsPremiumService,
  ) {}

  /** Buyer says they paid. Returns only the order id; an admin approves it. */
  @UseGuards(JwtAuthenticationGuard)
  @Post('request')
  request(@Req() req: RequestWithUser, @Body() dto: RequestPremiumDto) {
    return this.paymentsPremiumService.request(req.user.id, dto);
  }
}
