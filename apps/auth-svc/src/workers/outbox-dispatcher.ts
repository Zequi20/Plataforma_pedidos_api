import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';

import type { OutboxEvent } from '@apipedidos/shared';

interface OutboxDispatcherOptions {
  prisma: PrismaClient;
  logger: Logger;
  intervalMs: number;
}

interface OutboxDispatcherHandle {
  stop: () => void;
}

export const startOutboxDispatcher = ({ prisma, logger, intervalMs }: OutboxDispatcherOptions): OutboxDispatcherHandle => {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const tick = async (): Promise<void> => {
    if (stopped) {
      return;
    }

    try {
      const events = await prisma.$transaction(async tx => {
        const pending = await tx.outboxEvent.findMany({
          where: { status: 'PENDING' },
          orderBy: { createdAt: 'asc' },
          take: 10
        });

        if (pending.length === 0) {
          return [] as OutboxEvent[];
        }

        const ids = pending.map(event => event.id);
        const claimed = await tx.outboxEvent.updateMany({
          where: {
            id: { in: ids },
            status: 'PENDING'
          },
          data: {
            status: 'PROCESSING'
          }
        });

        if (claimed.count === 0) {
          return [] as OutboxEvent[];
        }

        const locked = await tx.outboxEvent.findMany({
          where: {
            id: { in: ids },
            status: 'PROCESSING'
          }
        });

        return locked as unknown as OutboxEvent[];
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead
      });

      for (const event of events) {
        try {
          logger.info({ event }, 'Dispatching outbox event');

          await prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
              status: 'PROCESSED',
              processedAt: new Date(),
              error: null
            }
          });
        } catch (error) {
          logger.error({ error, eventId: event.id }, 'Failed to dispatch outbox event');
          await prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
              status: 'FAILED',
              retries: { increment: 1 },
              error: error instanceof Error ? error.message : 'Unknown error'
            }
          });
        }
      }
    } catch (error) {
      logger.error({ error }, 'Outbox dispatcher tick failed');
    } finally {
      if (!stopped) {
        timer = setTimeout(() => {
          void tick();
        }, intervalMs);
      }
    }
  };

  timer = setTimeout(() => {
    void tick();
  }, intervalMs);

  const stop = (): void => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
    }
  };

  return { stop };
};
