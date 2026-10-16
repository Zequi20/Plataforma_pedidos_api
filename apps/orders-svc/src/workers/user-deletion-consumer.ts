import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import { env } from '../env';
import type { CustomerDataEraser } from '../modules/privacy/customer-data-eraser';

const USER_DELETED_EVENT = 'auth.user.deleted';
const STREAM_GROUP = `${env.SERVICE_NAME}:cg`;
const CONSUMER_NAME = `${env.SERVICE_NAME}:consumer:${process.pid}`;
const BATCH_SIZE = 20;
const BLOCK_MS = 5000;
// Pending entries idle this long are taken over, including those left by a previous process.
const PENDING_MIN_IDLE_MS = 60_000;

type StreamEntry = [string, string[]];

const isStreamEntry = (value: unknown): value is StreamEntry =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === 'string' &&
  Array.isArray(value[1]) &&
  value[1].every(item => typeof item === 'string');

const entriesFrom = (raw: unknown): StreamEntry[] => {
  if (!Array.isArray(raw)) return [];
  const entries: StreamEntry[] = [];
  for (const record of raw) {
    if (Array.isArray(record) && Array.isArray(record[1])) {
      entries.push(...record[1].filter(isStreamEntry));
    }
  }
  return entries;
};

const valuesFrom = (keyValues: string[]): Record<string, string> => {
  const values: Record<string, string> = {};
  for (let index = 0; index + 1 < keyValues.length; index += 2) {
    values[keyValues[index]] = keyValues[index + 1];
  }
  return values;
};

/**
 * Reads `auth.user.deleted` from the auth stream and erases the customer's
 * order data. Entries that fail stay pending and are retried with the sweep.
 */
export class UserDeletionConsumer {
  private stopped = false;
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    private readonly redis: Redis,
    private readonly eraser: CustomerDataEraser,
    private readonly logger: Logger,
    private readonly stream: string = env.AUTH_STREAM,
    private readonly sweepIntervalMs: number = env.CUSTOMER_ERASURE_SWEEP_INTERVAL_MS,
  ) {}

  async start(): Promise<void> {
    await this.redis
      .xgroup('CREATE', this.stream, STREAM_GROUP, '0-0', 'MKSTREAM')
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('BUSYGROUP')) throw error;
      });

    await this.retryPending();
    await this.runSweep();
    this.sweepTimer = setInterval(() => {
      void this.retryPending().then(() => this.runSweep());
    }, this.sweepIntervalMs);

    this.loop().catch((error: unknown) => {
      this.logger.error({ error }, 'User deletion consumer loop failed');
    });
  }

  stop(): void {
    this.stopped = true;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  /** Processes one stream entry. Returns false when it must be retried. */
  async handleEntry([id, keyValues]: StreamEntry): Promise<boolean> {
    const values = valuesFrom(keyValues);
    const type = values.type ?? values.eventType;
    if (type !== USER_DELETED_EVENT) {
      await this.redis.xack(this.stream, STREAM_GROUP, id);
      return true;
    }

    try {
      const payload = JSON.parse(values.payload ?? '{}') as {
        userId?: unknown;
        deletedAt?: unknown;
      };
      const userId = Number(payload.userId);
      if (!Number.isInteger(userId) || userId <= 0) {
        this.logger.warn({ entryId: id }, 'Ignoring auth.user.deleted without a valid userId');
      } else {
        const deletedAt =
          typeof payload.deletedAt === 'string' ? new Date(payload.deletedAt) : new Date();
        await this.eraser.forgetCustomer(
          userId,
          Number.isNaN(deletedAt.getTime()) ? new Date() : deletedAt,
        );
      }
      await this.redis.xack(this.stream, STREAM_GROUP, id);
      return true;
    } catch (error) {
      this.logger.error(
        { error, entryId: id },
        'Could not erase deleted customer data; will retry',
      );
      return false;
    }
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        const raw = await this.redis.xreadgroup(
          'GROUP',
          STREAM_GROUP,
          CONSUMER_NAME,
          'COUNT',
          BATCH_SIZE,
          'BLOCK',
          BLOCK_MS,
          'STREAMS',
          this.stream,
          '>',
        );
        for (const entry of entriesFrom(raw)) {
          await this.handleEntry(entry);
        }
      } catch (error) {
        this.logger.error({ error }, 'User deletion consumer iteration failed; retrying');
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
  }

  /**
   * Retries the group's unacknowledged entries. The consumer name includes the pid, so after a
   * restart the old entries belong to a consumer that no longer exists; XAUTOCLAIM takes them over.
   */
  private async retryPending(): Promise<void> {
    try {
      let cursor = '0-0';
      do {
        const raw = await this.redis.xautoclaim(
          this.stream,
          STREAM_GROUP,
          CONSUMER_NAME,
          PENDING_MIN_IDLE_MS,
          cursor,
          'COUNT',
          BATCH_SIZE,
        );
        if (!Array.isArray(raw) || typeof raw[0] !== 'string' || !Array.isArray(raw[1])) break;

        cursor = raw[0];
        for (const entry of raw[1].filter(isStreamEntry)) {
          await this.handleEntry(entry);
        }
      } while (cursor !== '0-0');
    } catch (error) {
      this.logger.error({ error }, 'Could not retry pending user deletion events');
    }
  }

  private async runSweep(): Promise<void> {
    try {
      await this.eraser.sweep();
    } catch (error) {
      this.logger.error({ error }, 'Customer data erasure sweep failed');
    }
  }
}
