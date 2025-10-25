import { NotificationChannel, NotificationStatus, Prisma, PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';

import { createOutboxEvent } from '@apipedidos/shared';

const EVENT_TYPE = 'notifications.notification.created';

interface CreateNotificationInput {
  recipient: string;
  channel: NotificationChannel;
  subject?: string;
  body: string;
}

export class NotificationService {
  constructor(private readonly prisma: PrismaClient, private readonly logger: Logger) {}

  async createNotification(input: CreateNotificationInput) {
    return this.prisma.$transaction(async tx => {
      const notification = await tx.notification.create({
        data: {
          recipient: input.recipient,
          channel: input.channel,
          subject: input.subject ?? null,
          body: input.body,
          status: NotificationStatus.PENDING
        }
      });

      const outbox = createOutboxEvent(EVENT_TYPE, notification.id, {
        notificationId: notification.id,
        channel: notification.channel,
        recipient: notification.recipient
      });

      await tx.outboxEvent.create({
        data: {
          id: outbox.id,
          aggregateId: outbox.aggregateId,
          eventType: outbox.eventType,
          payload: outbox.payload,
          status: outbox.status,
          occurredAt: outbox.occurredAt,
          processedAt: outbox.processedAt,
          retries: outbox.retries
        }
      });

      this.logger.info({ notificationId: notification.id }, 'Notification enqueued');
      return notification;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });
  }

  listNotifications(limit = 50) {
    return this.prisma.notification.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit
    });
  }

  async markSent(notificationId: string) {
    await this.prisma.notification.update({
      where: { id: notificationId },
      data: {
        status: NotificationStatus.SENT,
        sentAt: new Date(),
        error: null
      }
    });
  }

  async markFailed(notificationId: string, error: string) {
    await this.prisma.notification.update({
      where: { id: notificationId },
      data: {
        status: NotificationStatus.FAILED,
        error
      }
    });
  }
}
