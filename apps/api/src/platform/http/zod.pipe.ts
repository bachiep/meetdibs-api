import type { PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { AppError } from '../errors.js';

/** Validates one input. Object schemas must be strict so that unknown fields are rejected. */
export class ZodPipe<Schema extends z.ZodType> implements PipeTransform<unknown, z.output<Schema>> {
  constructor(private readonly schema: Schema) {}

  transform(value: unknown): z.output<Schema> {
    const parsed = this.schema.safeParse(value);
    if (parsed.success) return parsed.data;
    const fields = parsed.error.issues.flatMap<{ path: string; reason: string }>((issue) =>
      issue.code === 'unrecognized_keys'
        ? issue.keys.map((key) => ({ path: [...issue.path, key].join('.'), reason: issue.code }))
        : [{ path: issue.path.join('.'), reason: issue.code }],
    );
    throw new AppError('VALIDATION_FAILED', 'Dữ liệu gửi lên không hợp lệ.', { fields });
  }
}
