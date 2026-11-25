import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { SYSTEM } from './config/constants.js';
import { env } from './config/env.js';
import { errorHandlerMiddleware } from './middleware/error-handler.js';
import { authRateLimiter, globalRateLimiter } from './middleware/rate-limiter.js';
import { requestIdMiddleware } from './middleware/request-id.js';
import { requestLoggerMiddleware } from './middleware/request-logger.js';
import { apiRouter } from './routes/index.js';

const LOCAL_DEV_ORIGIN_RE =
  /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3})(:\d+)?$/;

function isLocalDevOrigin(origin: string): boolean {
  return LOCAL_DEV_ORIGIN_RE.test(origin);
}

export function createApp(): express.Express {
  const app = express();

  app.set('trust proxy', 1);

  app.use(requestIdMiddleware);
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  const allowedOrigins =
    env.CORS_ORIGIN === '*'
      ? []
      : env.CORS_ORIGIN.split(',')
          .map((s) => s.trim())
          .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (
          !origin ||
          env.CORS_ORIGIN === '*' ||
          allowedOrigins.includes(origin) ||
          (env.NODE_ENV === 'development' && isLocalDevOrigin(origin))
        ) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
      exposedHeaders: [
        'Idempotency-Replayed',
        'X-Total-Count',
        'X-Has-More',
        'X-Data-Origin',
        'X-Demo-Count',
        'X-Live-Count',
        'X-Suppression-K',
        'X-Date-Range-From',
        'X-Date-Range-To',
      ],
    }),
  );

  app.use(requestLoggerMiddleware);
  app.use(express.json({ limit: '2mb' }));
  app.use(globalRateLimiter());

  const authPaths = [
    '/api/auth/google',
    '/api/auth/otp/verify',
    '/api/auth/otp/resend',
    '/api/auth/otp/cancel',
    '/api/auth/demo-login',
    '/api/v1/auth/google',
    '/api/v1/auth/otp/verify',
    '/api/v1/auth/otp/resend',
    '/api/v1/auth/otp/cancel',
    '/api/v1/auth/demo-login',
  ];
  for (const path of authPaths) {
    app.use(path, authRateLimiter());
  }

  // Mount unified router on /api/v1 first so it is not swallowed by /api prefix matching
  app.use(SYSTEM.V1_PREFIX, apiRouter);
  app.use(SYSTEM.API_PREFIX, apiRouter);

  app.use((req, res) => {
    res.status(404).json({
      error: `Endpoint ${req.method} ${req.originalUrl} not found`,
      ...(req.id ? { requestId: req.id } : {}),
    });
  });

  app.use(errorHandlerMiddleware);

  return app;
}

export const app = createApp();

