import { Prisma, type PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';

import type { OutboxEvent, OutboxStatus } from '@apipedidos/shared';

interface OutboxDispatcherOptions {
  prisma: PrismaClient;
  logger: Logger;
  intervalMs: number;
}

interface OutboxDispatcherHandle {
  stop: () => void;
}

type DbOutboxEvent = Awaited<ReturnType<PrismaClient['outboxEvent']['findMany']>>[number];

const toOutboxEvent = (event: DbOutboxEvent): OutboxEvent<Prisma.JsonValue> => ({
  id: event.id.toString(),
  aggregateId: event.aggregateId,
  type: event.type,
  eventType: event.type,
  payload: event.payload,
  createdAt: event.createdAt.toISOString(),
  processedAt: event.processedAt ? event.processedAt.toISOString() : null,
  status: event.status as OutboxStatus,
  retries: event.retries
});

export const startOutboxDispatcher = ({
  prisma,
  logger,
  intervalMs
}: OutboxDispatcherOptions): OutboxDispatcherHandle => {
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
          return [] as OutboxEvent<Prisma.JsonValue>[];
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
          return [] as OutboxEvent<Prisma.JsonValue>[];
        }

        const locked = await tx.outboxEvent.findMany({
          where: {
            id: { in: ids },
            status: 'PROCESSING'
          }
        });

        return locked.map(toOutboxEvent);
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead
      });

      for (const event of events) {
        try {
          logger.info({ event }, 'Dispatching notification outbox event');

          await prisma.outboxEvent.update({
            where: { id: Number(event.id) },
            data: {
              status: 'PROCESSED',
              processedAt: new Date(),
              error: null
            }
          });
        } catch (error) {
          logger.error({ error, eventId: event.id }, 'Failed to process notification outbox event');
          await prisma.outboxEvent.update({
            where: { id: Number(event.id) },
            data: {
              status: 'FAILED',
              retries: { increment: 1 },
              error: error instanceof Error ? error.message : 'Unknown error'
            }
          });
        }
      }
    } catch (error) {
      logger.error({ error }, 'Notification outbox dispatcher tick failed');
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
