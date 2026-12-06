import { ApiProperty } from '@nestjs/swagger';
import {
  IsArray,
  IsNotEmpty,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class UpdateStatusDto {
  @ApiProperty({ description: 'Id of the course' })
  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty()
  ids: string[];

  @ApiProperty({ description: 'Status of the course' })
  @IsString()
  @IsNotEmpty()
  status: string;
}

export class UnpublishCourseDto {
  @ApiProperty({ description: 'Shown to the instructor', maxLength: 500 })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}
