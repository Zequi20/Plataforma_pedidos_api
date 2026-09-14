import { Queue, QueueEvents, Worker, type Job, type JobsOptions, type Processor } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import { env } from '../../env';
import type { DeviceService } from '../devices/device-service';
import {
  NOTIFICATION_CHANNEL,
  NOTIFICATION_STATUS,
  type NotificationService,
  type JsonObject,
} from './notification-service';
import type { PushProvider, PushPayload } from './push-provider';

export interface PushJobData {
  jobId: string;
  userId: number;
  template: string;
  payload: PushPayload;
  targetTokens?: string[];
}

export interface PushProcessorDependencies {
  deviceService: DeviceService;
  notificationService: NotificationService;
  pushProvider: PushProvider;
  logger: Logger;
}

type PushJob = Pick<Job<PushJobData>, 'data' | 'attemptsMade' | 'updateData' | 'opts'>;

export const processPushJob = async (
  job: PushJob,
  { deviceService, notificationService, pushProvider, logger }: PushProcessorDependencies,
): Promise<void> => {
  const { userId, template, payload } = job.data;
  const attempt = job.attemptsMade + 1;
  const maxAttempts = job.opts?.attempts ?? 5;
  logger.info(
    { jobId: job.data.jobId, userId, template, attempt, maxAttempts },
    'Processing push notification attempt',
  );

  const registeredTokens = await deviceService.findTokensByUser(userId);
  const targetTokenSet = job.data.targetTokens ? new Set(job.data.targetTokens) : undefined;
  const tokens = targetTokenSet
    ? registeredTokens.filter(token => targetTokenSet.has(token.fcmToken))
    : registeredTokens;
  const payloadForLog: JsonObject = {
    title: payload.title,
    body: payload.body,
    ...(payload.data ? { data: payload.data } : {}),
  };

  if (tokens.length === 0) {
    const error = 'No device tokens registered';
    await notificationService.log({
      userId,
      template,
      channel: NOTIFICATION_CHANNEL.push,
      payload: payloadForLog,
      status: NOTIFICATION_STATUS.FAILED,
      retryCount: job.attemptsMade,
      error,
    });
    logger.warn({ userId, template }, 'Skipping push notification: no tokens');
    // A token may be registered just after login while this job is running.
    // Let BullMQ retry instead of turning that race into a permanent loss.
    throw new Error(error);
  }

  let result;
  try {
    result = await pushProvider.sendToDevices(tokens, payload);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    await notificationService.log({
      userId,
      template,
      channel: NOTIFICATION_CHANNEL.push,
      payload: payloadForLog,
      status: NOTIFICATION_STATUS.FAILED,
      retryCount: job.attemptsMade,
      error: message,
    });
    throw error;
  }

  const invalidTokens = result.permanentFailures.map(failure => failure.fcmToken);
  if (invalidTokens.length > 0) {
    await deviceService.removeTokens(invalidTokens);
  }

  const retryableTokens = result.transientFailures.map(failure => failure.fcmToken);
  const errorMessage =
    result.failureCount > 0
      ? `${result.failureCount} of ${tokens.length} FCM deliveries failed`
      : null;

  await notificationService.log({
    userId,
    template,
    channel: NOTIFICATION_CHANNEL.push,
    payload: payloadForLog,
    status:
      result.failureCount > 0 && result.successCount === 0
        ? NOTIFICATION_STATUS.FAILED
        : NOTIFICATION_STATUS.SENT,
    retryCount: job.attemptsMade,
    error: errorMessage,
  });

  if (retryableTokens.length > 0) {
    await job.updateData({
      ...job.data,
      targetTokens: retryableTokens,
    });
    throw new Error(`Transient FCM delivery failure for ${retryableTokens.length} tokens`);
  }

  logger.debug({ userId, template, result }, 'Push notification dispatched');
};

export class PushQueue {
  private readonly queue: Queue<PushJobData>;
  private readonly events: QueueEvents;
  private worker: Worker<PushJobData> | undefined;

  private createQueueConnection(): Redis {
    return this.redis.duplicate({
      maxRetriesPerRequest: null,
      enableOfflineQueue: false,
    });
  }

  constructor(
    private readonly redis: Redis,
    private readonly deviceService: DeviceService,
    private readonly notificationService: NotificationService,
    private readonly pushProvider: PushProvider,
    private readonly logger: Logger,
  ) {
    const connection = this.createQueueConnection();
    this.queue = new Queue<PushJobData>(env.PUSH_QUEUE_NAME, { connection });
    this.events = new QueueEvents(env.PUSH_QUEUE_NAME, {
      connection: this.createQueueConnection(),
    });
    this.events.on('failed', ({ jobId, failedReason }) => {
      this.logger.error({ jobId, failedReason }, 'Push job failed');
    });
  }

  async enqueue(data: PushJobData, options?: JobsOptions): Promise<void> {
    // BullMQ reserves ':' in custom job IDs. Normalize IDs from callers while
    // retaining their deterministic identity for replay-safe enqueueing.
    const queueJobId = data.jobId.replaceAll(':', '-');
    await this.queue.add(
      queueJobId,
      { ...data, jobId: queueJobId },
      {
        attempts: 5,
        backoff: {
          type: 'exponential',
          delay: 5_000,
        },
        ...options,
        // Retain deterministic job IDs long enough for stream replays to find
        // the already-enqueued job and avoid sending a duplicate notification.
        removeOnComplete: { age: 7 * 24 * 60 * 60, count: 100_000 },
        removeOnFail: { age: 30 * 24 * 60 * 60, count: 100_000 },
      },
    );
  }

  start(): void {
    if (this.worker) {
      return;
    }

    const processor: Processor<PushJobData> = job =>
      processPushJob(job, {
        deviceService: this.deviceService,
        notificationService: this.notificationService,
        pushProvider: this.pushProvider,
        logger: this.logger,
      });

    this.worker = new Worker(env.PUSH_QUEUE_NAME, processor, {
      connection: this.createQueueConnection(),
      concurrency: 5,
    });
  }

  async shutdown(): Promise<void> {
    await this.worker?.close();
    await this.queue.close();
    await this.events.close();
  }
}
