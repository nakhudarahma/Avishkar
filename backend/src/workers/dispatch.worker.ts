import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { env } from '../config/env.js';
import { processDueDispatches } from '../services/dispatch.service.js';
import type { DispatchWorkerTickStats } from '../types/dispatch.js';
import { logger } from '../utils/logger.js';

export interface DispatchWorkerOptions {
  workerId?: string;
  intervalMs?: number;
  leaseSeconds?: number;
  batchSize?: number;
}

export interface DispatchWorkerController {
  readonly workerId: string;
  start: () => void;
  stop: () => Promise<void>;
  runOnce: () => Promise<DispatchWorkerTickStats>;
  getStats: () => {
    workerId: string;
    running: boolean;
    inFlight: boolean;
    totalTicks: number;
    totalClaimed: number;
    totalExpanded: number;
    totalExhausted: number;
    totalErrors: number;
    lastTick: DispatchWorkerTickStats | null;
  };
}

export function createDispatchWorker(
  options?: DispatchWorkerOptions,
): DispatchWorkerController {
  const workerId =
    options?.workerId?.trim() || `${os.hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;
  const intervalMs = options?.intervalMs ?? env.DISPATCH_WORKER_INTERVAL_MS;
  const leaseSeconds = options?.leaseSeconds ?? env.DISPATCH_WORKER_LEASE_SECONDS;
  const batchSize = options?.batchSize ?? env.DISPATCH_WORKER_BATCH_SIZE;

  let running = false;
  let timer: NodeJS.Timeout | null = null;
  let activeRunPromise: Promise<DispatchWorkerTickStats> | null = null;

  const counters = {
    totalTicks: 0,
    totalClaimed: 0,
    totalExpanded: 0,
    totalExhausted: 0,
    totalErrors: 0,
    lastTick: null as DispatchWorkerTickStats | null,
  };

  async function executeTick(): Promise<DispatchWorkerTickStats> {
    const tickStats = await processDueDispatches(workerId, {
      leaseSeconds,
      limit: batchSize,
    });

    counters.totalTicks += 1;
    counters.totalClaimed += tickStats.claimedCount;
    counters.totalExpanded += tickStats.expandedCount;
    counters.totalExhausted += tickStats.exhaustedCount;
    counters.totalErrors += tickStats.errorCount;
    counters.lastTick = tickStats;

    if (
      tickStats.claimedCount > 0 ||
      tickStats.outboxClaimedCount > 0 ||
      tickStats.errorCount > 0
    ) {
      logger.info('Dispatch worker tick processed work', {
        workerId,
        claimedCount: tickStats.claimedCount,
        expandedCount: tickStats.expandedCount,
        exhaustedCount: tickStats.exhaustedCount,
        cancelledCount: tickStats.cancelledCount,
        expiredOffersCount: tickStats.expiredOffersCount,
        offersCreatedCount: tickStats.offersCreatedCount,
        outboxClaimedCount: tickStats.outboxClaimedCount,
        outboxCompletedCount: tickStats.outboxCompletedCount,
        errorCount: tickStats.errorCount,
      });
    }

    return tickStats;
  }

  function scheduleNext(): void {
    if (!running) return;
    timer = setTimeout(() => {
      timer = null;
      void runOnce().finally(() => {
        if (running) scheduleNext();
      });
    }, intervalMs);
    // Allow process shutdown cleanly without keeping orphan handle alive if stopped
    timer.unref?.();
  }

  async function runOnce(): Promise<DispatchWorkerTickStats> {
    if (activeRunPromise) {
      return activeRunPromise;
    }

    activeRunPromise = executeTick().finally(() => {
      activeRunPromise = null;
    });

    return activeRunPromise;
  }

  function start(): void {
    if (running) return;
    running = true;
    logger.info('Progressive dispatch worker started', {
      workerId,
      intervalMs,
      leaseSeconds,
      batchSize,
    });
    void runOnce().finally(() => {
      if (running) scheduleNext();
    });
  }

  async function stop(): Promise<void> {
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (activeRunPromise) {
      await activeRunPromise;
    }
    logger.info('Progressive dispatch worker stopped', {
      workerId,
      totalTicks: counters.totalTicks,
      totalClaimed: counters.totalClaimed,
      totalExpanded: counters.totalExpanded,
      totalExhausted: counters.totalExhausted,
      totalErrors: counters.totalErrors,
    });
  }

  return {
    workerId,
    start,
    stop,
    runOnce,
    getStats: () => ({
      workerId,
      running,
      inFlight: activeRunPromise !== null,
      ...counters,
    }),
  };
}
