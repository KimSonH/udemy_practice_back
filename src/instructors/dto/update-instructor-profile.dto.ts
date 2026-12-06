import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class UpdateInstructorProfileDto {
  @ApiPropertyOptional({ example: 'Cloud Architect · AWS SA Professional' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  headline?: string | null;

  @ApiPropertyOptional({
    description: 'HTML from the editor (4000 characters of text plus markup)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  bio?: string | null;

  @ApiPropertyOptional({
    example: {
      website: 'https://example.com',
      linkedin: 'https://www.linkedin.com/in/me',
    },
  })
  @IsOptional()
  @IsObject()
  links?: Record<string, string> | null;

  @ApiPropertyOptional({ description: 'Show the public instructor page' })
  @IsOptional()
  @IsBoolean()
  isPublic?: boolean;
}
