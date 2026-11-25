import type { NextFunction, Request, Response } from 'express';
import { MulterError } from 'multer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { errorHandlerMiddleware } from '../../src/middleware/error-handler.js';
import {
  AppError,
  badRequest,
  conflict,
  forbidden,
  internal,
  notFound,
  tooManyRequests,
  unauthorized,
  unprocessable,
} from '../../src/utils/errors.js';
import { sanitizeError } from '../../src/utils/sanitize-error.js';

function mockRes() {
  const res: Partial<Response> = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res as Response & {
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
  };
}

describe('Errors, sanitization, and centralized error handler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('constructs typed AppError instances via factories', () => {
    expect(badRequest('Bad', { field: 'x' })).toMatchObject({ status: 400, message: 'Bad' });
    expect(unauthorized()).toMatchObject({ status: 401 });
    expect(forbidden()).toMatchObject({ status: 403 });
    expect(notFound()).toMatchObject({ status: 404 });
    expect(conflict()).toMatchObject({ status: 409 });
    expect(unprocessable()).toMatchObject({ status: 422 });
    expect(tooManyRequests()).toMatchObject({ status: 429 });
    expect(internal()).toMatchObject({ status: 500 });
    expect(new AppError(502, 'Bad gateway')).toBeInstanceOf(Error);
  });

  it('sanitizes PostgreSQL/Supabase errors into safe client messages', () => {
    expect(sanitizeError({ code: '23505', message: 'duplicate key value' })).toContain(
      'already exists',
    );
    expect(sanitizeError({ code: '23503', message: 'fk constraint' })).toBe(
      'Data integrity error. Please check your input.',
    );
    expect(sanitizeError({ code: '23514', message: 'check failed' })).toBe(
      'Data integrity error. Please check your input.',
    );
    expect(sanitizeError({ code: '42501', message: 'insufficient_privilege' })).toBe(
      'Invalid request',
    );
    expect(sanitizeError({ message: 'new row violates row-level security policy' })).toBe(
      'Access denied',
    );
    expect(sanitizeError({ message: 'Invalid email address format' })).toBe(
      'Please provide a valid email address',
    );
    expect(sanitizeError({ message: 'raw sql stack detail' })).toBe(
      'An unexpected error occurred',
    );
  });

  it('handles AppError, ZodError, MulterError, and unknown errors cleanly', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const req = { id: 'req-42' } as Request;
    const next = vi.fn() as NextFunction;

    const r1 = mockRes();
    errorHandlerMiddleware(conflict('Already claimed'), req, r1, next);
    expect(r1.status).toHaveBeenCalledWith(409);
    expect(r1.json).toHaveBeenCalledWith({ error: 'Already claimed', requestId: 'req-42' });

    const r2 = mockRes();
    errorHandlerMiddleware(new ZodError([]), req, r2, next);
    expect(r2.status).toHaveBeenCalledWith(400);
    expect(r2.json).toHaveBeenCalledWith(expect.objectContaining({ error: 'Validation failed' }));

    const r3 = mockRes();
    errorHandlerMiddleware(new MulterError('LIMIT_FILE_SIZE'), req, r3, next);
    expect(r3.status).toHaveBeenCalledWith(400);

    const r4 = mockRes();
    errorHandlerMiddleware(new Error('DB connection leaked: password=secret'), req, r4, next);
    expect(r4.status).toHaveBeenCalledWith(500);
    expect(r4.json).toHaveBeenCalledWith({
      error: 'Internal server error',
      requestId: 'req-42',
    });
    expect(errSpy).toHaveBeenCalled();
  });
});
