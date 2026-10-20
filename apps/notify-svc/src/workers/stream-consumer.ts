import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import { env } from '../env';
import {
  NOTIFICATION_CHANNEL,
  type NotificationService,
} from '../modules/notifications/notification-service';
import type { PushQueue } from '../modules/notifications/push-queue';
import {
  buildNotificationsForEvent,
  type StreamEvent,
} from '../modules/notifications/template-builder';
import type { NotifyGateway } from '../ws/notify-gateway';
import type { AuthClient } from '../modules/auth/auth-client';
import type { DeviceService } from '../modules/devices/device-service';
import type { EmailProvider } from '../modules/notifications/email-provider';
import { buildPasswordResetEmail } from '../modules/notifications/email-templates';
import type { UserDataEraser } from '../modules/privacy/user-data-eraser';

const STREAM_GROUP = `${env.SERVICE_NAME}:cg`;
const CONSUMER_NAME = `${env.SERVICE_NAME}:consumer:${process.pid}`;
const RECIPIENT_EVENTS = new Set([
  'orders.order.created',
  'orders.order.assigned',
  'orders.order.status_changed',
  'orders.order.offer_created',
  'orders.order.offer_closed',
  'orders.order.payment_updated',
]);
const STREAM_BATCH_SIZE = 20;
const USER_DELETED_EVENT = 'auth.user.deleted';
const PASSWORD_RESET_EVENT = 'auth.user.password_reset_requested';

interface RawEntry {
  id: string;
  values: Record<string, string>;
}

type StreamEntryTuple = [string, string[]];
type StreamRecord = [string, StreamEntryTuple[]];

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string');

const isStreamEntry = (value: unknown): value is StreamEntryTuple =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === 'string' &&
  isStringArray(value[1]);

const isStreamRecord = (value: unknown): value is StreamRecord =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === 'string' &&
  Array.isArray(value[1]) &&
  value[1].every(isStreamEntry);

export class StreamConsumer {
  private stopped = false;
  private readonly streams = [env.ORDERS_STREAM, env.AUTH_STREAM];

  constructor(
    private readonly redis: Redis,
    private readonly notificationService: NotificationService,
    private readonly pushQueue: PushQueue,
    private readonly gateway: NotifyGateway,
    private readonly logger: Logger,
    private readonly authClient?: AuthClient,
    private readonly deviceService?: Pick<DeviceService, 'removeAllForUser'>,
    private readonly emailProvider?: EmailProvider,
    private readonly userDataEraser?: Pick<UserDataEraser, 'forgetUser'>,
  ) {}

  async start(): Promise<void> {
    await Promise.all(
      this.streams.map(stream =>
        this.redis
          .xgroup('CREATE', stream, STREAM_GROUP, '0-0', 'MKSTREAM')
          .catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            if (!message.includes('BUSYGROUP')) {
              throw error;
            }
          }),
      ),
    );

    try {
      await this.recoverPendingMessages();
    } catch (error) {
      this.logger.error({ error }, 'Initial pending stream recovery failed');
    }

    this.loop().catch((error: unknown) => {
      this.logger.error({ error }, 'Stream consumer loop failed');
    });
  }

  stop(): void {
    this.stopped = true;
  }

  private async loop(): Promise<void> {
    let nextRecoveryAt = 0;
    while (!this.stopped) {
      try {
        if (Date.now() >= nextRecoveryAt) {
          try {
            await this.recoverPendingMessages();
          } finally {
            nextRecoveryAt = Date.now() + env.STREAM_PENDING_CLAIM_INTERVAL_MS;
          }
        }

        const rawResult = await this.redis.xreadgroup(
          'GROUP',
          STREAM_GROUP,
          CONSUMER_NAME,
          'COUNT',
          STREAM_BATCH_SIZE,
          'BLOCK',
          5000,
          'STREAMS',
          ...this.streams,
          ...this.streams.map(() => '>'),
        );

        if (!rawResult) continue;

        const result = this.parseReadGroupResult(rawResult);

        for (const [stream, entries] of result) {
          for (const entry of entries) {
            await this.processEntry(stream, entry);
          }
        }
      } catch (error: unknown) {
        this.logger.error({ error }, 'Stream consumer iteration failed; retrying');
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
  }

  private async processEntry(stream: string, entry: StreamEntryTuple): Promise<void> {
    const [id, keyValues] = entry;
    const values = this.parseEntry(keyValues);

    try {
      await this.handleEvent(stream, { id, values });
      await this.redis.xack(stream, STREAM_GROUP, id);
      try {
        await this.redis.del(this.streamRetryKey(stream, id));
      } catch (error) {
        this.logger.warn({ error, stream, entryId: id }, 'Could not clear stream retry counter');
      }
      this.logger.info({ stream, entryId: id }, 'Processed stream event');
    } catch (error: unknown) {
      const attempts = await this.recordStreamFailure(stream, id);
      const terminal = attempts >= env.STREAM_MAX_PROCESSING_ATTEMPTS;
      if (terminal) {
        try {
          await this.redis.xadd(
            this.deadLetterStream(stream),
            '*',
            'originalStream',
            stream,
            'originalEntryId',
            id,
            'attempts',
            String(attempts),
            'error',
            error instanceof Error ? error.message : String(error),
            'values',
            JSON.stringify(values),
          );
          await this.redis.xack(stream, STREAM_GROUP, id);
          await this.redis.del(this.streamRetryKey(stream, id));
          this.logger.error(
            { error, stream, entryId: id, attempts },
            'Stream event moved to dead-letter after retry limit',
          );
        } catch (deadLetterError) {
          this.logger.error(
            { error, deadLetterError, stream, entryId: id, attempts },
            'Could not move failed stream event to dead-letter; leaving it pending',
          );
        }
        return;
      }

      this.logger.error(
        { error, stream, entryId: id, attempts, maxAttempts: env.STREAM_MAX_PROCESSING_ATTEMPTS },
        'Failed processing stream event; it will be retried',
      );
    }
  }

  private async recoverPendingMessages(): Promise<void> {
    for (const stream of this.streams) {
      let cursor = '0-0';
      do {
        const result = await this.autoClaim(stream, cursor);
        cursor = result.nextId;
        for (const entry of result.entries) {
          await this.processEntry(stream, entry);
        }
        if (result.entries.length === 0) break;
      } while (cursor !== '0-0');
    }
  }

  private async autoClaim(
    stream: string,
    cursor: string,
  ): Promise<{ nextId: string; entries: StreamEntryTuple[] }> {
    const redisWithAutoClaim = this.redis as unknown as {
      xautoclaim: (...args: unknown[]) => Promise<unknown>;
    };
    const raw = await redisWithAutoClaim.xautoclaim(
      stream,
      STREAM_GROUP,
      CONSUMER_NAME,
      env.STREAM_PENDING_MIN_IDLE_MS,
      cursor,
      'COUNT',
      STREAM_BATCH_SIZE,
    );
    if (!Array.isArray(raw) || typeof raw[0] !== 'string' || !Array.isArray(raw[1])) {
      return { nextId: '0-0', entries: [] };
    }
    return {
      nextId: raw[0],
      entries: raw[1].filter(isStreamEntry),
    };
  }

  private async recordStreamFailure(stream: string, id: string): Promise<number> {
    const key = this.streamRetryKey(stream, id);
    const attempts = await this.redis.incr(key);
    await this.redis.expire(
      key,
      Math.max(60, Math.ceil(env.STREAM_PENDING_MIN_IDLE_MS / 1000) * 4),
    );
    return attempts;
  }

  private streamRetryKey(stream: string, id: string): string {
    return `${env.SERVICE_NAME}:stream-retries:${stream}:${id}`;
  }

  private deadLetterStream(stream: string): string {
    return `${stream}${env.STREAM_DEAD_LETTER_SUFFIX}`;
  }

  private parseEntry(keyValues: string[]): Record<string, string> {
    const values: Record<string, string> = {};
    for (let i = 0; i < keyValues.length; i += 2) {
      const key = keyValues[i];
      const value = keyValues[i + 1];
      values[key] = value;
    }
    return values;
  }

  private async handleEvent(stream: string, entry: RawEntry): Promise<void> {
    const type = entry.values.type ?? entry.values.eventType;
    const payloadRaw = entry.values.payload;

    if (!type || !payloadRaw) {
      throw new Error('Malformed stream event: missing type or payload');
    }

    const payload = JSON.parse(payloadRaw) as unknown;
    const event: StreamEvent = {
      id: entry.values.id ?? entry.id,
      type,
      payload,
      createdAt: entry.values.createdAt,
    };

    if (event.type === USER_DELETED_EVENT) {
      await this.forgetDeletedUserDevices(event);
      return;
    }

    if (event.type === PASSWORD_RESET_EVENT) {
      await this.sendPasswordResetEmail(event);
    }

    const enrichedEvent = await this.resolveRecipientUsers(event);
    const jobs = buildNotificationsForEvent(enrichedEvent);

    for (const job of jobs) {
      const dedupKey = `${enrichedEvent.id}:${job.userId}`;
      if (await this.notificationService.isDeduplicated(enrichedEvent.id, job.userId)) {
        this.logger.debug({ dedupKey }, 'Skipping duplicate notification');
        continue;
      }

      await this.pushQueue.enqueue({
        // Keep the BullMQ id deterministic so a replay cannot create a second job.
        jobId: `${enrichedEvent.id}-${job.userId}`,
        userId: job.userId,
        template: job.template,
        payload: {
          title: job.title,
          body: job.body,
          data: {
            ...job.data,
            template: job.template,
            source: enrichedEvent.type,
          },
        },
      });
      await this.notificationService.markDeduplicated(enrichedEvent.id, job.userId);

      if (job.channel === NOTIFICATION_CHANNEL.push) {
        this.gateway.emitToUser(job.userId, 'notifications.push', {
          template: job.template,
          title: job.title,
          body: job.body,
          data: job.data,
          source: enrichedEvent.type,
        });
      }
    }
  }

  /** Users without a session can only receive the reset code by email. */
  private async sendPasswordResetEmail(event: StreamEvent): Promise<void> {
    const payload = (event.payload ?? {}) as {
      userId?: unknown;
      email?: unknown;
      resetCode?: unknown;
      expiresAt?: unknown;
    };
    const userId = Number(payload.userId);
    if (
      !this.emailProvider ||
      !Number.isInteger(userId) ||
      typeof payload.email !== 'string' ||
      typeof payload.resetCode !== 'string' ||
      typeof payload.expiresAt !== 'string'
    ) {
      return;
    }

    const dedupEventId = `${event.id}:email`;
    if (await this.notificationService.isDeduplicated(dedupEventId, userId)) {
      return;
    }

    await this.emailProvider.send(
      buildPasswordResetEmail({
        to: payload.email,
        code: payload.resetCode,
        expiresAt: payload.expiresAt,
      }),
    );
    await this.notificationService.markDeduplicated(dedupEventId, userId);
  }

  /** Deleted accounts must stop receiving pushes and their FCM tokens must not be retained. */
  private async forgetDeletedUserDevices(event: StreamEvent): Promise<void> {
    const userId = Number((event.payload as { userId?: unknown } | null)?.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return;
    }

    if (this.deviceService) {
      const removed = await this.deviceService.removeAllForUser(userId);
      this.logger.info({ userId, removed }, 'Removed device tokens for deleted user');
    }
    if (this.userDataEraser) {
      const erased = await this.userDataEraser.forgetUser(userId);
      this.logger.info(
        { userId, ...erased },
        'Erased feedback and notification log of deleted user',
      );
    }
  }

  /** Resolve profile IDs to auth user IDs once before templates create push jobs. */
  private async resolveRecipientUsers(event: StreamEvent): Promise<StreamEvent> {
    if (
      !this.authClient ||
      !RECIPIENT_EVENTS.has(event.type) ||
      !event.payload ||
      typeof event.payload !== 'object'
    ) {
      return event;
    }

    const payload = event.payload as Record<string, unknown>;
    if (
      event.type === 'orders.order.status_changed' &&
      payload.automatic === true &&
      typeof payload.toStatus === 'string' &&
      payload.toStatus.trim().toUpperCase() === 'CONFIRMED'
    ) {
      return event;
    }
    const merchantId = this.toPositiveInt(payload.merchantId);
    const courierId = this.toPositiveInt(payload.courierId);
    const merchantUserId = this.toPositiveInt(payload.merchantUserId);
    const courierUserId = this.toPositiveInt(payload.courierUserId);
    const merchantIds = merchantId && !merchantUserId ? [merchantId] : undefined;
    const courierIds = courierId && !courierUserId ? [courierId] : undefined;

    if (!merchantIds && !courierIds) {
      return event;
    }

    const references = await this.authClient.lookupReferences({ merchantIds, courierIds });
    const merchant = merchantId
      ? references.merchants.find(reference => reference.id === merchantId)
      : undefined;
    const courier = courierId
      ? references.couriers.find(reference => reference.id === courierId)
      : undefined;
    const resolvedPayload = {
      ...payload,
      ...(merchantUserId || !merchant?.userId ? {} : { merchantUserId: merchant.userId }),
      ...(courierUserId || !courier?.user?.id ? {} : { courierUserId: courier.user.id }),
    };

    return { ...event, payload: resolvedPayload };
  }

  private toPositiveInt(value: unknown): number | undefined {
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isInteger(number) && number > 0 ? number : undefined;
  }

  private parseReadGroupResult(result: unknown): StreamRecord[] {
    if (!Array.isArray(result)) {
      return [];
    }

    return result.filter(isStreamRecord);
  }
}
