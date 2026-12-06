import { ValidationError } from 'class-validator';

/**
 * One `{field, message}` per failed property. Nested DTOs report their errors
 * in `children` with no `constraints`, so they are walked with a dotted path
 * (`answers.audience`) instead of crashing the response into a 500.
 */
export function flattenValidationErrors(
  errors: ValidationError[],
  prefix = '',
): { field: string; message: string }[] {
  return errors.flatMap((e) =>
    e.children?.length
      ? flattenValidationErrors(e.children, `${prefix}${e.property}.`)
      : [
          {
            field: prefix + e.property,
            message: Object.values(e.constraints ?? {})[0] ?? 'Invalid value',
          },
        ],
  );
}
