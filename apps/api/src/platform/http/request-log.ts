import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';

const logger = new Logger('HTTP');

export const requestIdOf = (response: Response) => response.getHeader('X-Request-Id') as string;

/** Gives each request an id and logs one line when it ends. Query, headers and body stay out. */
export function requestLog(request: Request, response: Response, next: NextFunction) {
  const requestId = randomUUID();
  const started = performance.now();
  const path = request.path;
  response.setHeader('X-Request-Id', requestId);
  response.on('close', () => {
    logger.log({
      requestId,
      method: request.method,
      path,
      status: response.statusCode,
      ms: Math.round(performance.now() - started),
    });
  });
  next();
}
