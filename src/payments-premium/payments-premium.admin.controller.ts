import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import JwtAdminAuthenticationGuard from 'src/authentication/guard/jwt-admin-authentication.guard';
import { PaymentsPremiumService } from './payments-premium.service';
import { AdminPremiumOrdersQuery } from './dto/create-order-premium.dto';

@ApiTags('Admin Premium Orders')
@ApiBearerAuth()
@Controller('admin/premium-orders')
@UseGuards(JwtAdminAuthenticationGuard)
export class PaymentsPremiumAdminController {
  constructor(private readonly service: PaymentsPremiumService) {}

  @Get()
  list(@Query() query: AdminPremiumOrdersQuery) {
    return this.service.listForAdmin(query.status ?? 'pending');
  }

  @Post(':id/approve')
  approve(@Param('id', ParseIntPipe) id: number) {
    return this.service.approve(id);
  }

  @Post(':id/reject')
  reject(@Param('id', ParseIntPipe) id: number) {
    return this.service.reject(id);
  }
}
