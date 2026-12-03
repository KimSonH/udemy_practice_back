import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsInt, IsPositive } from 'class-validator';

export class CreateSepayOrderDto {
  /** Only courses for now: premium needs a server-side price first. */
  @ApiProperty({ enum: ['course'], example: 'course' })
  @IsIn(['course'])
  productType: 'course';

  @ApiProperty({ example: 3, description: 'Course id' })
  @IsInt()
  @IsPositive()
  productRef: number;
}
