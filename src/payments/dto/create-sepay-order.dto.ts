import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsIn, IsInt, IsPositive, ValidateIf } from 'class-validator';
import { PaymentProductType } from '../entities/payment-order.entity';

export class CreateSepayOrderDto {
  @ApiProperty({ enum: ['course', 'premium'], example: 'course' })
  @IsIn(['course', 'premium'])
  productType: PaymentProductType;

  @ApiProperty({ example: 3, description: 'Course id, or premium account id' })
  @IsInt()
  @IsPositive()
  productRef: number;

  /** Premium only: the login email of the account being bought (shown to the admin). */
  @ApiPropertyOptional({ example: 'acc@example.com' })
  @ValidateIf((o) => o.productType === 'premium')
  @IsEmail()
  accountEmail?: string;
}
