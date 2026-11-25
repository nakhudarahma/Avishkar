import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { ZodError } from 'zod';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export function errorHandlerMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const requestId = req.id;

  if (err instanceof AppError) {
    if (err.status >= 500) {
      logger.error(err.message, { status: err.status, requestId, details: err.details });
    }
    res.status(err.status).json({
      error: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  if (err instanceof ZodError) {
    const details = err.issues.map((i) => ({
      field: i.path.join('.'),
      message: i.message,
    }));
    res.status(400).json({
      error: 'Validation failed',
      details,
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  if (err instanceof multer.MulterError || (err as { code?: string })?.code === 'LIMIT_FILE_SIZE') {
    res.status(400).json({
      error: 'File is invalid or exceeds the upload limit',
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  logger.error('Unhandled server error', {
    requestId,
    error: err instanceof Error ? err.message : String(err),
  });

  res.status(500).json({
    error: 'Internal server error',
    ...(requestId ? { requestId } : {}),
  });
}
