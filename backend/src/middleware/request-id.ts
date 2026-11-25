import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const existingId = req.headers['x-request-id'];
  const requestId =
    typeof existingId === 'string' && existingId.trim() ? existingId.trim() : randomUUID();

  req.id = requestId;
  res.setHeader('x-request-id', requestId);
  next();
}
