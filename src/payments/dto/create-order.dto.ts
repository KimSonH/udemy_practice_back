import { IsNotEmpty, IsNumber, IsOptional } from 'class-validator';

export class CreateOrderDto {
  @IsNotEmpty()
  @IsNumber()
  courseId: number;

  /** Ignored: the server charges the course's stored price. Kept so older clients still validate. */
  @IsOptional()
  @IsNumber()
  price?: number;
}
