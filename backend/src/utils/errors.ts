// Application Error Envelope matching { error: string, details?: unknown }

export class AppError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export const badRequest = (message = 'Bad request', details?: unknown): AppError =>
  new AppError(400, message, details);

export const unauthorized = (message = 'Authentication required'): AppError =>
  new AppError(401, message);

export const forbidden = (message = 'Forbidden'): AppError =>
  new AppError(403, message);

export const notFound = (message = 'Resource not found'): AppError =>
  new AppError(404, message);

export const conflict = (message = 'Conflict', details?: unknown): AppError =>
  new AppError(409, message, details);

export const unprocessable = (message = 'Unprocessable entity', details?: unknown): AppError =>
  new AppError(422, message, details);

export const tooManyRequests = (message = 'Too many requests'): AppError =>
  new AppError(429, message);

export const internal = (message = 'Internal server error'): AppError =>
  new AppError(500, message);
