import { app } from './app.js';
import { SYSTEM } from './config/constants.js';
import { env } from './config/env.js';
import { logger } from './utils/logger.js';
import { createDispatchWorker } from './workers/dispatch.worker.js';

export const dispatchWorker = createDispatchWorker();
export { app };

if (env.NODE_ENV !== 'test') {
  const server = app.listen(env.PORT, '0.0.0.0', () => {
    logger.info(`${SYSTEM.NAME} listening`, {
      port: env.PORT,
      environment: env.NODE_ENV,
      version: SYSTEM.VERSION,
    });
  });

  if (env.DISPATCH_WORKER_ENABLED) {
    dispatchWorker.start();
  } else {
    logger.info('Progressive dispatch worker disabled via DISPATCH_WORKER_ENABLED=false');
  }

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Graceful shutdown requested', { signal });
    void dispatchWorker.stop().finally(() => {
      server.close(() => {
        process.exit(0);
      });
    });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}
