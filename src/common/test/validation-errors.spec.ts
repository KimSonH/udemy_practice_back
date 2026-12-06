import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ApplyInstructorDto } from 'src/instructors/dto/apply-instructor.dto';
import { flattenValidationErrors } from '../validation-errors';

describe('flattenValidationErrors', () => {
  it('reports nested DTO errors with a dotted field instead of throwing', async () => {
    const dto = plainToInstance(ApplyInstructorDto, {
      answers: { experience: 'none', contentType: 'video', audience: 'huge' },
      acceptTerms: false,
    });
    const out = flattenValidationErrors(
      await validate(dto, { stopAtFirstError: true }),
    );
    expect(out).toEqual(
      expect.arrayContaining([
        { field: 'answers.audience', message: expect.any(String) },
        {
          field: 'acceptTerms',
          message: 'You must accept the instructor terms',
        },
      ]),
    );
  });
});
