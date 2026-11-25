import rateLimit from 'express-rate-limit';
import { RATE_LIMITS } from '../config/constants.js';
import { env } from '../config/env.js';

export function globalRateLimiter() {
  return rateLimit({
    windowMs: RATE_LIMITS.STANDARD_WINDOW_MS,
    limit: RATE_LIMITS.STANDARD_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => env.NODE_ENV === 'test' && process.env.TEST_RATE_LIMIT !== '1',
    message: { error: 'Too many requests, please try again later' },
  });
}

export function authRateLimiter() {
  return rateLimit({
    windowMs: RATE_LIMITS.AUTH_WINDOW_MS,
    limit: RATE_LIMITS.AUTH_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => env.NODE_ENV === 'test' && process.env.TEST_RATE_LIMIT !== '1',
    message: { error: 'Too many attempts, please try again later' },
  });
}
