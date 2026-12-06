import { Type } from 'class-transformer';
import { IsInt, IsPositive } from 'class-validator';

export class RequestPaypalCourseDto {
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  courseId: number;
}
