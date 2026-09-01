import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '#prisma/client';
import type { Logger } from '@apipedidos/shared';

import type { AutomaticAssignmentJobProcessingResult } from '../modules/orders/order-service';

interface AutomaticAssignmentProcessor {
  processAutomaticAssignmentJob(
    orderId: number,
    changedBy: number,
    round: number,
  ): Promise<AutomaticAssignmentJobProcessingResult>;
  recoverAutomaticAssignmentJobs(limit?: number): Promise<number>;
}

interface AutomaticAssignmentWorkerOptions {
  prisma: PrismaClient;
  logger: Logger;
  processor: AutomaticAssignmentProcessor;
  intervalMs: number;
  retryInitialDelayMs: number;
  retryMaxDelayMs: number;
  lockTimeoutMs: number;
  reconcileIntervalMs: number;
  batchSize?: number;
}

export interface AutomaticAssignmentWorker {
  stop(): Promise<void>;
}

const errorMessage = (error: unknown): string => {
  const message = error instanceof Error ? error.message : 'Unknown automatic assignment error';
  return message.slice(0, 2_000);
};

const retryDelay = (attempts: number, initialDelayMs: number, maxDelayMs: number): number => {
  const exponent = Math.min(Math.max(attempts, 0), 20);
  return Math.min(maxDelayMs, initialDelayMs * 2 ** exponent);
};

export const startAutomaticAssignmentWorker = ({
  prisma,
  logger,
  processor,
  intervalMs,
  retryInitialDelayMs,
  retryMaxDelayMs,
  lockTimeoutMs,
  reconcileIntervalMs,
  batchSize = 20,
}: AutomaticAssignmentWorkerOptions): AutomaticAssignmentWorker => {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let inFlight: Promise<void> | undefined;
  let lastReconciledAt = 0;

  const scheduleNextTick = (): void => {
    if (!stopped) {
      timer = setTimeout(run, intervalMs);
    }
  };

  const tick = async (): Promise<void> => {
    const now = new Date();

    if (now.getTime() - lastReconciledAt >= reconcileIntervalMs) {
      lastReconciledAt = now.getTime();
      try {
        const recovered = await processor.recoverAutomaticAssignmentJobs(batchSize);
        if (recovered > 0) {
          logger.warn({ recovered }, 'Recovered orders missing an automatic assignment job');
        }
      } catch (error) {
        logger.error({ error }, 'Automatic assignment reconciliation failed');
      }
    }

    const staleBefore = new Date(now.getTime() - lockTimeoutMs);
    const dueJobs = await prisma.automaticAssignmentJob.findMany({
      where: {
        nextAttemptAt: { lte: now },
        OR: [{ lockedAt: null }, { lockedAt: { lte: staleBefore } }],
      },
      orderBy: { nextAttemptAt: 'asc' },
      take: batchSize,
      select: {
        orderId: true,
        changedBy: true,
        round: true,
        attempts: true,
      },
    });

    for (const job of dueJobs) {
      if (stopped) {
        return;
      }

      const lockToken = randomUUID();
      const lockedAt = new Date();
      const claimed = await prisma.automaticAssignmentJob.updateMany({
        where: {
          orderId: job.orderId,
          nextAttemptAt: { lte: lockedAt },
          OR: [{ lockedAt: null }, { lockedAt: { lte: staleBefore } }],
        },
        data: { lockedAt, lockToken },
      });

      if (claimed.count === 0) {
        continue;
      }

      try {
        const result = await processor.processAutomaticAssignmentJob(
          job.orderId,
          job.changedBy,
          job.round,
        );
        if (result.outcome === 'completed') {
          await prisma.automaticAssignmentJob.deleteMany({
            where: { orderId: job.orderId, lockToken },
          });
          continue;
        }

        await prisma.automaticAssignmentJob.updateMany({
          where: { orderId: job.orderId, lockToken },
          data: {
            nextAttemptAt: new Date(Date.now() + result.delayMs),
            attempts: 0,
            lockedAt: null,
            lockToken: null,
            lastError: null,
            ...(result.round ? { round: result.round } : {}),
          },
        });
      } catch (error) {
        const delayMs = retryDelay(job.attempts, retryInitialDelayMs, retryMaxDelayMs);
        await prisma.automaticAssignmentJob.updateMany({
          where: { orderId: job.orderId, lockToken },
          data: {
            nextAttemptAt: new Date(Date.now() + delayMs),
            attempts: { increment: 1 },
            lockedAt: null,
            lockToken: null,
            lastError: errorMessage(error),
          },
        });
        logger.warn(
          { error, orderId: job.orderId, retryInMs: delayMs },
          'Automatic assignment failed and will be retried',
        );
      }
    }
  };

  function run(): void {
    if (stopped || inFlight) {
      return;
    }

    inFlight = tick()
      .catch((error: unknown) => {
        logger.error({ error }, 'Automatic assignment worker tick failed');
      })
      .finally(() => {
        inFlight = undefined;
        scheduleNextTick();
      });
  }

  run();

  return {
    async stop(): Promise<void> {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
      }
      await inFlight;
    },
  };
};
