import type { PrismaClient } from '#prisma/client';

export const NOTIFICATION_CHANNEL = {
  push: 'push',
  ws: 'ws',
} as const;

export type NotificationChannel = (typeof NOTIFICATION_CHANNEL)[keyof typeof NOTIFICATION_CHANNEL];

export const NOTIFICATION_STATUS = {
  SENT: 'SENT',
  FAILED: 'FAILED',
} as const;

export type NotificationStatus = (typeof NOTIFICATION_STATUS)[keyof typeof NOTIFICATION_STATUS];

export type JsonValue = string | number | boolean | null | JsonObject | JsonArray;

export interface JsonObject {
  [key: string]: JsonValue;
}

type JsonArray = JsonValue[];

export interface NotificationLogInput {
  userId: number;
  channel: NotificationChannel;
  template: string;
  payload: JsonValue;
  status: NotificationStatus;
  retryCount?: number;
  error?: string | null;
}

interface NotificationDedup {
  eventId: string;
  userId: number;
  createdAt: Date;
}

interface NotificationLog {
  id: number;
  userId: number;
  channel: NotificationChannel;
  template: string;
  payload: JsonValue;
  status: NotificationStatus;
  error: string | null;
  retryCount: number;
  createdAt: Date;
}

interface NotificationDedupDelegate {
  findUnique(args: {
    where: { eventId_userId: { eventId: string; userId: number } };
  }): Promise<NotificationDedup | null>;
  create(args: { data: { eventId: string; userId: number } }): Promise<NotificationDedup>;
}

interface NotificationLogDelegate {
  create(args: {
    data: {
      userId: number;
      channel: NotificationChannel;
      template: string;
      payload: JsonValue;
      status: NotificationStatus;
      error: string | null;
      retryCount: number;
    };
  }): Promise<NotificationLog>;
}

interface NotificationPrismaClient {
  notificationDedup: NotificationDedupDelegate;
  notificationLog: NotificationLogDelegate;
}

export class NotificationService {
  private readonly notificationDedup: NotificationDedupDelegate;
  private readonly notificationLog: NotificationLogDelegate;

  constructor(private readonly prisma: PrismaClient) {
    const client = prisma as unknown as NotificationPrismaClient;
    this.notificationDedup = client.notificationDedup;
    this.notificationLog = client.notificationLog;
  }

  async isDeduplicated(eventId: string, userId: number): Promise<boolean> {
    const existing = await this.notificationDedup.findUnique({
      where: { eventId_userId: { eventId, userId } },
    });
    return existing !== null;
  }

  async markDeduplicated(eventId: string, userId: number): Promise<boolean> {
    try {
      await this.notificationDedup.create({
        data: {
          eventId,
          userId,
        },
      });
      return true;
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        return false;
      }
      throw error;
    }
  }

  /** @deprecated Use isDeduplicated + markDeduplicated around the queue enqueue. */
  async ensureDedup(eventId: string, userId: number): Promise<boolean> {
    return this.markDeduplicated(eventId, userId);
  }

  log(input: NotificationLogInput): Promise<NotificationLog> {
    return this.notificationLog.create({
      data: {
        userId: input.userId,
        channel: input.channel,
        template: input.template,
        payload: input.payload,
        status: input.status,
        error: input.error ?? null,
        retryCount: input.retryCount ?? 0,
      },
    });
  }
}
