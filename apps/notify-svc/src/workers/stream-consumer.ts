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

const STREAM_GROUP = `${env.SERVICE_NAME}:cg`;
const CONSUMER_NAME = `${env.SERVICE_NAME}:consumer:${process.pid}`;
const RECIPIENT_EVENTS = new Set([
  'orders.order.created',
  'orders.order.assigned',
  'orders.order.status_changed',
  'orders.order.offer_created',
  'orders.order.offer_closed',
]);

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

    this.loop().catch((error: unknown) => {
      this.logger.error({ error }, 'Stream consumer loop failed');
    });
  }

  stop(): void {
    this.stopped = true;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      const rawResult = await this.redis.xreadgroup(
        'GROUP',
        STREAM_GROUP,
        CONSUMER_NAME,
        'COUNT',
        20,
        'BLOCK',
        5000,
        'STREAMS',
        ...this.streams,
        ...this.streams.map(() => '>'),
      );

      if (!rawResult) {
        continue;
      }

      const result = this.parseReadGroupResult(rawResult);

      if (result.length === 0) {
        continue;
      }

      for (const [stream, entries] of result) {
        for (const entry of entries) {
          const [id, keyValues] = entry;
          const values = this.parseEntry(keyValues);

          try {
            await this.handleEvent(stream, { id, values });
            await this.redis.xack(stream, STREAM_GROUP, id);
          } catch (error: unknown) {
            this.logger.error({ error, stream, entryId: id }, 'Failed processing stream event');
          }
        }
      }
    }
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
      this.logger.warn({ entry }, 'Skipping malformed stream event');
      return;
    }

    const payload = JSON.parse(payloadRaw) as unknown;
    const event: StreamEvent = {
      id: entry.values.id ?? entry.id,
      type,
      payload,
      createdAt: entry.values.createdAt,
    };

    const enrichedEvent = await this.resolveRecipientUsers(event);
    const jobs = buildNotificationsForEvent(enrichedEvent);

    for (const job of jobs) {
      const dedupKey = `${enrichedEvent.id}:${job.userId}`;
      const shouldNotify = await this.notificationService.ensureDedup(enrichedEvent.id, job.userId);
      if (!shouldNotify) {
        this.logger.debug({ dedupKey }, 'Skipping duplicate notification');
        continue;
      }

      await this.pushQueue.enqueue({
        jobId: dedupKey,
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
