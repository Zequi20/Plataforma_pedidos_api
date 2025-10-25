import { NotificationStatus, Prisma, PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';

import type { OutboxEvent } from '@apipedidos/shared';

import { NotificationService } from '../modules/notifications/notification-service';

interface OutboxDispatcherOptions {
  prisma: PrismaClient;
  logger: Logger;
  intervalMs: number;
}

const EVENT_TYPE = 'notifications.notification.created';

export const startOutboxDispatcher = ({ prisma, logger, intervalMs }: OutboxDispatcherOptions) => {
  const notificationService = new NotificationService(prisma, logger);
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const tick = async () => {
    if (stopped) {
      return;
    }

    try {
      const events = await prisma.$transaction(async tx => {
        const pending = await tx.outboxEvent.findMany({
          where: { status: 'PENDING' },
          orderBy: { occurredAt: 'asc' },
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
          if (event.eventType === EVENT_TYPE) {
            const notification = await prisma.notification.findUnique({
              where: { id: event.aggregateId }
            });

            if (!notification) {
              logger.warn({ eventId: event.id }, 'Notification not found for outbox event');
              await prisma.outboxEvent.update({
                where: { id: event.id },
                data: {
                  status: 'PROCESSED',
                  processedAt: new Date(),
                  error: null
                }
              });
              continue;
            }

            logger.info({ notificationId: notification.id }, 'Dispatching notification');
            // Simulate sending notification
            await notificationService.markSent(notification.id);
          }

          await prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
              status: 'PROCESSED',
              processedAt: new Date(),
              error: null
            }
          });
        } catch (error) {
          logger.error({ error, eventId: event.id }, 'Failed to process notification outbox event');
          if (event.eventType === EVENT_TYPE) {
            await notificationService.markFailed(
              event.aggregateId,
              error instanceof Error ? error.message : 'Unknown error'
            );
          }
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
      logger.error({ error }, 'Notification outbox dispatcher tick failed');
    } finally {
      if (!stopped) {
        timer = setTimeout(tick, intervalMs);
      }
    }
  };

  timer = setTimeout(tick, intervalMs);

  const stop = () => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
    }
  };

  return { stop };
};
