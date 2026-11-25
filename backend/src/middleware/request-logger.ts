import type { NextFunction, Request, Response } from 'express';
import { logger } from '../utils/logger.js';

export function requestLoggerMiddleware(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();
  const { method, originalUrl, ip } = req;

  res.on('finish', () => {
    const duration = Date.now() - start;
    const { statusCode } = res;

    if (originalUrl.includes('/health') && statusCode === 200) {
      return;
    }

    const logMeta = {
      method,
      path: originalUrl,
      status: statusCode,
      durationMs: duration,
      ip,
      requestId: req.id,
    };

    if (statusCode >= 500) {
      logger.error('HTTP Request failed', logMeta);
    } else if (statusCode >= 400) {
      logger.warn('HTTP Client error', logMeta);
    } else {
      logger.info('HTTP Request handled', logMeta);
    }
  });

  next();
}
