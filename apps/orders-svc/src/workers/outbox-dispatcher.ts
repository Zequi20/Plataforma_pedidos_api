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
  maxRetries?: number;
  processingTimeoutMs?: number;
  streamName?: string;
}

type OutboxBatchOptions = Omit<OutboxDispatcherOptions, 'intervalMs'>;

const serializeEvent = (event: PrismaOutboxEvent, attempt: number): SerializedOutboxEvent => ({
  id: String(event.id),
  aggregateId: event.aggregateId,
  type: event.type,
  payload: event.payload,
  status: 'PROCESSING',
  retries: attempt,
  eventType: event.type,
  createdAt: event.createdAt.toISOString(),
  processedAt: event.processedAt?.toISOString() ?? null,
});

export const dispatchOutboxBatch = async ({
  prisma,
  logger,
  redis,
  maxRetries = 8,
  processingTimeoutMs = 60_000,
  streamName = 'orders.events',
}: OutboxBatchOptions): Promise<number> => {
  const staleBefore = new Date(Date.now() - processingTimeoutMs);
  const retryableWhere: Prisma.OutboxEventWhereInput = {
    retries: { lt: maxRetries },
    OR: [
      { status: 'PENDING' },
      { status: 'FAILED' },
      { status: 'PROCESSING', updatedAt: { lt: staleBefore } },
    ],
  };

  const events = await prisma.$transaction(
    async tx => {
      await tx.outboxEvent.updateMany({
        where: {
          status: 'PROCESSING',
          retries: { gte: maxRetries },
          updatedAt: { lt: staleBefore },
        },
        data: {
          status: 'FAILED',
          error: `Processing lease expired after ${maxRetries} attempts`,
        },
      });

      const candidates = await tx.outboxEvent.findMany({
        where: retryableWhere,
        orderBy: { createdAt: 'asc' },
        take: 10,
      });
      const claimed: SerializedOutboxEvent[] = [];

      for (const event of candidates) {
        const result = await tx.outboxEvent.updateMany({
          where: { id: event.id, ...retryableWhere },
          data: {
            status: 'PROCESSING',
            retries: { increment: 1 },
          },
        });
        if (result.count === 1) {
          claimed.push(serializeEvent(event, event.retries + 1));
        }
      }

      return claimed;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );

  for (const event of events) {
    try {
      logger.info(
        { eventId: event.id, eventType: event.type, attempt: event.retries, maxRetries },
        'Dispatching outbox event',
      );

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
        event.createdAt,
      );

      await prisma.outboxEvent.update({
        where: { id: Number(event.id) },
        data: {
          status: 'PROCESSED',
          processedAt: new Date(),
          error: null,
        },
      });
      logger.info(
        { eventId: event.id, eventType: event.type, attempt: event.retries },
        'Outbox event dispatched',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      const terminal = event.retries >= maxRetries;
      logger.error(
        {
          error,
          eventId: event.id,
          eventType: event.type,
          attempt: event.retries,
          maxRetries,
          terminal,
        },
        terminal
          ? 'Outbox event exhausted dispatch attempts'
          : 'Outbox event dispatch failed; it will be retried',
      );
      await prisma.outboxEvent.update({
        where: { id: Number(event.id) },
        data: {
          status: 'FAILED',
          error: terminal ? `Retry limit reached: ${message}` : message,
        },
      });
    }
  }

  return events.length;
};

export const startOutboxDispatcher = (options: OutboxDispatcherOptions): { stop: () => void } => {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const tick = async (): Promise<void> => {
    if (stopped) return;

    try {
      await dispatchOutboxBatch(options);
    } catch (error) {
      options.logger.error({ error }, 'Outbox dispatcher tick failed');
    } finally {
      if (!stopped) {
        timer = setTimeout(() => void tick(), options.intervalMs);
      }
    }
  };

  timer = setTimeout(() => void tick(), options.intervalMs);

  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
};
