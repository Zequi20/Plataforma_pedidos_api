import { NotificationChannel, NotificationStatus, Prisma, PrismaClient } from '@prisma/client';

export interface NotificationLogInput {
  userId: string;
  channel: NotificationChannel;
  template: string;
  payload: Prisma.JsonValue;
  status: NotificationStatus;
  retryCount?: number;
  error?: string | null;
}

export class NotificationService {
  constructor(private readonly prisma: PrismaClient) {}

  async ensureDedup(eventId: string, userId: string): Promise<boolean> {
    try {
      await this.prisma.notificationDedup.create({
        data: {
          eventId,
          userId
        }
      });
      return true;
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        return false;
      }
      throw error;
    }
  }

  async log(input: NotificationLogInput) {
    return this.prisma.notificationLog.create({
      data: {
        userId: input.userId,
        channel: input.channel,
        template: input.template,
        payload: input.payload,
        status: input.status,
        error: input.error ?? null,
        retryCount: input.retryCount ?? 0
      }
    });
  }
}
