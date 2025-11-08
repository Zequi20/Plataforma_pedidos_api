import { Prisma, type PrismaClient } from '#prisma/client';
import type { Redis } from 'ioredis';
import type { Logger } from '@apipedidos/shared';

type PrismaOutboxEvent = Prisma.OutboxEventGetPayload<Prisma.OutboxEventDefaultArgs>;

type SerializedOutboxEvent = Pick<
  PrismaOutboxEvent,
  'aggregateId' | 'type' | 'payload' | 'status' | 'retries'
> & {
  id: string;
  eventType: string;
  createdAt: string;
  processedAt: string | null;
};

interface OutboxDispatcherOptions {
  prisma: PrismaClient;
  logger: Logger;
  redis: Redis;
  intervalMs: number;
  streamName?: string;
}

export const startOutboxDispatcher = ({ prisma, logger, redis, intervalMs, streamName = 'orders.events' }: OutboxDispatcherOptions): { stop: () => void } => {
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
          return [] as SerializedOutboxEvent[];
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
          return [] as SerializedOutboxEvent[];
        }

        const locked = await tx.outboxEvent.findMany({
          where: {
            id: { in: ids },
            status: 'PROCESSING'
          }
        });

        return locked.map(
          (event): SerializedOutboxEvent => ({
            id: String(event.id),
            aggregateId: event.aggregateId,
            type: event.type,
            payload: event.payload,
            status: event.status,
            retries: event.retries,
            eventType: event.type,
            createdAt: event.createdAt.toISOString(),
            processedAt: event.processedAt?.toISOString() ?? null
          })
        );
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead
      });

      for (const event of events) {
        try {
          logger.info({ event }, 'Dispatching outbox event');

          await redis.xadd(
            streamName,
            '*',
            'id',
            event.id,
            'type',
            event.type,
            'aggregateId',
            event.aggregateId,
            'payload',
            JSON.stringify(event.payload),
            'createdAt',
            event.createdAt
          );

          await prisma.outboxEvent.update({
            where: { id: Number(event.id) },
            data: {
              status: 'PROCESSED',
              processedAt: new Date(),
              error: null
            }
          });
        } catch (error) {
          logger.error({ error, eventId: event.id }, 'Failed to dispatch outbox event');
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
