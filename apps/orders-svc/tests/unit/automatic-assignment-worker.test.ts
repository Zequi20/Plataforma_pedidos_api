import type { PrismaClient } from '#prisma/client';
import type { Logger } from '@apipedidos/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { startAutomaticAssignmentWorker } from '../../src/workers/automatic-assignment-worker';

const waitFor = async (assertion: () => void): Promise<void> => {
  const deadline = Date.now() + 1_000;
  let lastError: unknown;

  while (Date.now() < deadline) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }

  throw lastError;
};

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

describe('automatic assignment worker', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('processes a due job immediately after the worker starts', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ orderId: 91, changedBy: 201, round: 1, attempts: 0 }])
      .mockResolvedValue([]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      automaticAssignmentJob: { findMany, updateMany, deleteMany },
    } as unknown as PrismaClient;
    const processor = {
      recoverAutomaticAssignmentJobs: vi.fn().mockResolvedValue(0),
      processAutomaticAssignmentJob: vi.fn().mockResolvedValue({ outcome: 'completed' }),
    };

    const worker = startAutomaticAssignmentWorker({
      prisma,
      logger,
      processor,
      intervalMs: 1_000,
      retryInitialDelayMs: 100,
      retryMaxDelayMs: 1_000,
      lockTimeoutMs: 5_000,
      reconcileIntervalMs: 30_000,
    });

    await waitFor(() => expect(deleteMany).toHaveBeenCalledTimes(1));
    await worker.stop();

    expect(processor.processAutomaticAssignmentJob).toHaveBeenCalledWith(91, 201, 1);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { orderId: 91, lockToken: expect.any(String) },
    });
  });

  it('releases the job with exponential backoff after a transient failure', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ orderId: 92, changedBy: 202, round: 1, attempts: 2 }])
      .mockResolvedValue([]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      automaticAssignmentJob: {
        findMany,
        updateMany,
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    } as unknown as PrismaClient;
    const processor = {
      recoverAutomaticAssignmentJobs: vi.fn().mockResolvedValue(0),
      processAutomaticAssignmentJob: vi.fn().mockRejectedValue(new Error('auth-svc unavailable')),
    };

    const before = Date.now();
    const worker = startAutomaticAssignmentWorker({
      prisma,
      logger,
      processor,
      intervalMs: 1_000,
      retryInitialDelayMs: 100,
      retryMaxDelayMs: 1_000,
      lockTimeoutMs: 5_000,
      reconcileIntervalMs: 30_000,
    });

    await waitFor(() => expect(updateMany).toHaveBeenCalledTimes(2));
    await worker.stop();

    const retryUpdate = updateMany.mock.calls[1]?.[0] as {
      data: {
        nextAttemptAt: Date;
        attempts: { increment: number };
        lockedAt: null;
        lockToken: null;
        lastError: string;
      };
    };
    expect(retryUpdate.data).toMatchObject({
      attempts: { increment: 1 },
      lockedAt: null,
      lockToken: null,
      lastError: 'auth-svc unavailable',
    });
    expect(retryUpdate.data.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + 400);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: 92, retryInMs: 400 }),
      'Automatic assignment failed and will be retried',
    );
  });

  it('does not process a job claimed by another replica', async () => {
    const prisma = {
      automaticAssignmentJob: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([{ orderId: 93, changedBy: 203, round: 1, attempts: 0 }])
          .mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        deleteMany: vi.fn(),
      },
    } as unknown as PrismaClient;
    const processor = {
      recoverAutomaticAssignmentJobs: vi.fn().mockResolvedValue(0),
      processAutomaticAssignmentJob: vi.fn(),
    };

    const worker = startAutomaticAssignmentWorker({
      prisma,
      logger,
      processor,
      intervalMs: 1_000,
      retryInitialDelayMs: 100,
      retryMaxDelayMs: 1_000,
      lockTimeoutMs: 5_000,
      reconcileIntervalMs: 30_000,
    });

    await waitFor(() => expect(prisma.automaticAssignmentJob.updateMany).toHaveBeenCalledTimes(1));
    await worker.stop();

    expect(processor.processAutomaticAssignmentJob).not.toHaveBeenCalled();
  });

  it('persists the next round when every courier was already offered the order', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ orderId: 94, changedBy: 204, round: 1, attempts: 0 }])
      .mockResolvedValue([]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      automaticAssignmentJob: {
        findMany,
        updateMany,
        deleteMany: vi.fn(),
      },
    } as unknown as PrismaClient;
    const processor = {
      recoverAutomaticAssignmentJobs: vi.fn().mockResolvedValue(0),
      processAutomaticAssignmentJob: vi
        .fn()
        .mockResolvedValue({ outcome: 'reschedule', delayMs: 50, round: 2 }),
    };

    const worker = startAutomaticAssignmentWorker({
      prisma,
      logger,
      processor,
      intervalMs: 1_000,
      retryInitialDelayMs: 100,
      retryMaxDelayMs: 1_000,
      lockTimeoutMs: 5_000,
      reconcileIntervalMs: 30_000,
    });

    await waitFor(() => expect(updateMany).toHaveBeenCalledTimes(2));
    await worker.stop();

    expect(updateMany.mock.calls[1]?.[0]).toMatchObject({
      where: { orderId: 94, lockToken: expect.any(String) },
      data: { round: 2, attempts: 0, lockedAt: null, lockToken: null },
    });
  });
});
