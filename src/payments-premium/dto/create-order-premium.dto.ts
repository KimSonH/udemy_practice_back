import { IsEmail, IsIn, IsInt, IsOptional, Min } from 'class-validator';

/** A buyer saying they paid for a premium account; an admin approves it. */
export class RequestPremiumDto {
  @IsInt()
  @Min(1)
  accountId: number;

  @IsEmail()
  accountEmail: string;

  @IsIn(['vietqr', 'paypal'])
  orderBy: 'vietqr' | 'paypal';
}

export class AdminPremiumOrdersQuery {
  @IsOptional()
  @IsIn(['pending', 'completed', 'failed'])
  status?: 'pending' | 'completed' | 'failed';
}
