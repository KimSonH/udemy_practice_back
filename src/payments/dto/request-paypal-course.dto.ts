import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsPositive } from 'class-validator';

export class RequestPaypalCourseDto {
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  courseId: number;

  /** Which tab the buyer paid from: the QR fallback or PayPal (default). */
  @IsOptional()
  @IsIn(['qr', 'paypal'])
  channel?: 'qr' | 'paypal';
}
