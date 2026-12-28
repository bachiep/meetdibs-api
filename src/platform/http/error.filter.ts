import { Catch, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { AppError, ERROR_STATUS } from '../errors.js';
import { requestIdOf } from './request-log.js';

/** Errors raised by Nest, Express or the body parser carry an HTTP status; their text is not shown. */
function fromHttpStatus(error: unknown): AppError | undefined {
  const { status } = (error ?? {}) as { status?: unknown };
  if (typeof status !== 'number' || status < 400 || status >= 500) return undefined;
  if (status === 404) return new AppError('NOT_FOUND', 'Không tìm thấy.');
  return new AppError('VALIDATION_FAILED', 'Yêu cầu không hợp lệ.');
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Error');

  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const requestId = requestIdOf(response);
    let shown = error instanceof AppError ? error : fromHttpStatus(error);
    if (!shown) {
      // The stack only: other fields of a database error can contain the rejected values.
      const stack = error instanceof Error ? error.stack : `Thrown: ${typeof error}`;
      this.logger.error({ requestId, stack });
      shown = new AppError('INTERNAL_ERROR', 'Hệ thống gặp lỗi. Vui lòng thử lại sau.');
    }
    if (response.headersSent) return void response.destroy();
    const { code, message, details } = shown;
    response.status(ERROR_STATUS[code]).json({ code, message, details, requestId });
  }
}
