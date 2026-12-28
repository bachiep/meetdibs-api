import type { PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { AppError } from '../errors.js';

interface FieldError {
  path: string;
  reason: string;
}

const invalid = (fields: FieldError[]) =>
  new AppError('VALIDATION_FAILED', 'Dữ liệu gửi lên không hợp lệ.', { fields });

/** Paths of texts containing U+0000, which PostgreSQL refuses to store or compare. */
function nullCharacters(value: unknown, path: string[] = []): FieldError[] {
  if (typeof value === 'string') {
    return value.includes('\0') ? [{ path: path.join('.'), reason: 'null_character' }] : [];
  }
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) => nullCharacters(item, [...path, key]));
}

/** Validates one input. Object schemas must be strict so that unknown fields are rejected. */
export class ZodPipe<Schema extends z.ZodType> implements PipeTransform<unknown, z.output<Schema>> {
  constructor(private readonly schema: Schema) {}

  transform(value: unknown): z.output<Schema> {
    const parsed = this.schema.safeParse(value);
    if (parsed.success) {
      // After parsing, so that only the known shape is walked, however deep the input was.
      const refused = nullCharacters(parsed.data);
      if (refused.length > 0) throw invalid(refused);
      return parsed.data;
    }
    const fields = parsed.error.issues.flatMap<FieldError>((issue) =>
      issue.code === 'unrecognized_keys'
        ? issue.keys.map((key) => ({ path: [...issue.path, key].join('.'), reason: issue.code }))
        : [{ path: issue.path.join('.'), reason: issue.code }],
    );
    throw invalid(fields);
  }
}
