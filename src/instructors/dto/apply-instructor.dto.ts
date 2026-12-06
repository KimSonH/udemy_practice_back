import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { Equals, IsIn, ValidateNested } from 'class-validator';

export const EXPERIENCE = ['none', 'informal', 'professional', 'online'];
export const CONTENT_TYPES = ['practice_tests', 'video', 'both'];
export const AUDIENCES = ['none', 'small', 'large'];

export class InstructorAnswersDto {
  @ApiProperty({ enum: EXPERIENCE })
  @IsIn(EXPERIENCE)
  experience: string;

  @ApiProperty({ enum: CONTENT_TYPES })
  @IsIn(CONTENT_TYPES)
  contentType: string;

  @ApiProperty({ enum: AUDIENCES })
  @IsIn(AUDIENCES)
  audience: string;
}

export class ApplyInstructorDto {
  @ApiProperty({ type: InstructorAnswersDto })
  @ValidateNested()
  @Type(() => InstructorAnswersDto)
  answers: InstructorAnswersDto;

  @ApiProperty({ example: true })
  @Equals(true, { message: 'You must accept the instructor terms' })
  acceptTerms: boolean;
}

/** Admin: suspend an instructor, or reinstate them. */
export class SetInstructorStatusDto {
  @ApiProperty({ enum: ['approved', 'suspended'] })
  @IsIn(['approved', 'suspended'])
  status: 'approved' | 'suspended';
}
