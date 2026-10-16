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
  retentionMs?: number;
}

type OutboxBatchOptions = Omit<OutboxDispatcherOptions, 'intervalMs' | 'retentionMs'>;

type OutboxPurgeOptions = Pick<
  OutboxDispatcherOptions,
  'prisma' | 'redis' | 'maxRetries' | 'streamName' | 'retentionMs'
>;

const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PURGE_INTERVAL_MS = 60 * 60 * 1000;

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

/**
 * Payloads carry customer data (addresses, custom order details, courier messages), so events
 * that are done are kept only for `retentionMs`, both in the outbox table and in the Redis
 * stream. Events still waiting to be published are never removed.
 */
export const purgeExpiredEvents = async ({
  prisma,
  redis,
  maxRetries = 8,
  streamName = 'orders.events',
  retentionMs = DEFAULT_RETENTION_MS,
}: OutboxPurgeOptions): Promise<{ outbox: number; stream: number }> => {
  const cutoff = Date.now() - retentionMs;
  const { count } = await prisma.outboxEvent.deleteMany({
    where: {
      createdAt: { lt: new Date(cutoff) },
      OR: [{ status: 'PROCESSED' }, { status: 'FAILED', retries: { gte: maxRetries } }],
    },
  });
  // Stream ids start with the publish time in ms, so MINID drops every entry older than the cutoff.
  const stream = await redis.xtrim(streamName, 'MINID', `${cutoff}-0`);
  return { outbox: count, stream };
};

export const startOutboxDispatcher = (options: OutboxDispatcherOptions): { stop: () => void } => {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let nextPurgeAt = 0;

  const purge = async (): Promise<void> => {
    nextPurgeAt = Date.now() + PURGE_INTERVAL_MS;
    try {
      const purged = await purgeExpiredEvents(options);
      if (purged.outbox > 0 || purged.stream > 0) {
        options.logger.info(purged, 'Purged expired outbox events');
      }
    } catch (error) {
      options.logger.error({ error }, 'Outbox purge failed');
    }
  };

  const tick = async (): Promise<void> => {
    if (stopped) return;

    try {
      await dispatchOutboxBatch(options);
      if (Date.now() >= nextPurgeAt) await purge();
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
