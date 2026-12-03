import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsPositive } from 'class-validator';
import { PaymentOrderStatus } from '../entities/payment-order.entity';

export const ORDER_STATUSES: PaymentOrderStatus[] = [
  'pending',
  'paid',
  'expired',
  'needs_review',
];

export class AdminSepayOrdersQuery {
  @ApiPropertyOptional({ enum: ORDER_STATUSES, default: 'needs_review' })
  @IsOptional()
  @IsIn(ORDER_STATUSES)
  status?: PaymentOrderStatus;
}

export class ConfirmSepayOrderDto {
  /**
   * SePay id of the transfer that paid this order. Needed only when the order
   * has no transfer linked yet (the buyer's content missed the code).
   */
  @ApiPropertyOptional({ example: 29104209 })
  @IsOptional()
  @IsInt()
  @IsPositive()
  sepayId?: number;
}
