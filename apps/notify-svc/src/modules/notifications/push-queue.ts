import { Queue, QueueEvents, Worker, type JobsOptions, type Processor } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import { env } from '../../env';
import type { DeviceService } from '../devices/device-service';
import {
  NOTIFICATION_CHANNEL,
  NOTIFICATION_STATUS,
  type NotificationService,
  type JsonObject
} from './notification-service';
import type { PushProvider, PushPayload } from './push-provider';

export interface PushJobData {
  jobId: string;
  userId: string;
  template: string;
  payload: PushPayload;
  attempt?: number;
}

export class PushQueue {
  private readonly queue: Queue<PushJobData>;
  private readonly events: QueueEvents;
  private worker: Worker<PushJobData> | undefined;

  private createQueueConnection(): Redis {
    return this.redis.duplicate({
      maxRetriesPerRequest: null,
      enableOfflineQueue: false
    });
  }

  constructor(
    private readonly redis: Redis,
    private readonly deviceService: DeviceService,
    private readonly notificationService: NotificationService,
    private readonly pushProvider: PushProvider,
    private readonly logger: Logger
  ) {
    const connection = this.createQueueConnection();
    this.queue = new Queue<PushJobData>(env.PUSH_QUEUE_NAME, { connection });
    this.events = new QueueEvents(env.PUSH_QUEUE_NAME, { connection: this.createQueueConnection() });
    this.events.on('failed', ({ jobId, failedReason }) => {
      this.logger.error({ jobId, failedReason }, 'Push job failed');
    });
  }

  async enqueue(data: PushJobData, options?: JobsOptions): Promise<void> {
    await this.queue.add(data.jobId, data, {
      attempts: 5,
      backoff: {
        type: 'exponential',
        delay: 5_000
      },
      removeOnComplete: true,
      removeOnFail: false,
      ...options
    });
  }

  start(): void {
    if (this.worker) {
      return;
    }

    const processor: Processor<PushJobData> = async job => {
      const { userId, template, payload } = job.data;

      const tokens = await this.deviceService.findTokensByUser(userId);
      const payloadForLog: JsonObject = {
        title: payload.title,
        body: payload.body,
        ...(payload.data ? { data: payload.data } : {})
      };

      if (tokens.length === 0) {
        await this.notificationService.log({
          userId,
          template,
          channel: NOTIFICATION_CHANNEL.push,
          payload: payloadForLog,
          status: NOTIFICATION_STATUS.FAILED,
          retryCount: job.attemptsMade,
          error: 'No device tokens registered'
        });
        this.logger.warn({ userId, template }, 'Skipping push notification: no tokens');
        return;
      }

      const result = await this.pushProvider.sendToDevices(tokens, payload);

      if (result.failedTokens.length > 0) {
        await this.deviceService.removeTokens(result.failedTokens);
      }

      const errorMessage = result.failureCount > 0 ? 'Partial delivery failure' : null;

      await this.notificationService.log({
        userId,
        template,
        channel: NOTIFICATION_CHANNEL.push,
        payload: payloadForLog,
        status:
          result.failureCount > 0 && result.successCount === 0
            ? NOTIFICATION_STATUS.FAILED
            : NOTIFICATION_STATUS.SENT,
        retryCount: job.attemptsMade,
        error: errorMessage
      });

      if (result.failureCount > 0 && result.successCount === 0) {
        throw new Error('Push delivery failed for all tokens');
      }

      this.logger.debug({ userId, template, result }, 'Push notification dispatched');
    };

    this.worker = new Worker(env.PUSH_QUEUE_NAME, processor, {
      connection: this.createQueueConnection(),
      concurrency: 5
    });
  }

  async shutdown(): Promise<void> {
    await this.worker?.close();
    await this.queue.close();
    await this.events.close();
  }
}
