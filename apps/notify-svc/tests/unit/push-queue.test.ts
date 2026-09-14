import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import {
  processPushJob,
  type PushJobData,
  type PushProcessorDependencies,
} from '../../src/modules/notifications/push-queue';

const logger = pino({ level: 'silent' });

const makeJobData = (): PushJobData => ({
  jobId: 'job-1',
  userId: 201,
  template: 'order.updated',
  payload: {
    title: 'Order updated',
    body: 'Your order changed',
  },
});

describe('processPushJob', () => {
  it('retries when no token is registered yet', async () => {
    const log = vi.fn(async () => undefined);
    const dependencies = {
      deviceService: { findTokensByUser: vi.fn(async () => []) },
      notificationService: { log },
      pushProvider: { sendToDevices: vi.fn() },
      logger,
    } as unknown as PushProcessorDependencies;
    const job = {
      data: makeJobData(),
      attemptsMade: 0,
      updateData: vi.fn(async () => undefined),
    } as unknown as Parameters<typeof processPushJob>[0];

    await expect(processPushJob(job, dependencies)).rejects.toThrow('No device tokens registered');
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'FAILED', error: 'No device tokens registered' }),
    );
  });

  it('deletes only invalid tokens and retries only transient failures', async () => {
    const updateData = vi.fn(async () => undefined);
    const removeTokens = vi.fn(async () => undefined);
    const log = vi.fn(async () => undefined);
    const sendToDevices = vi.fn(async () => ({
      successCount: 1,
      failureCount: 2,
      permanentFailures: [
        {
          fcmToken: 'invalid-token',
          errorCode: 'messaging/registration-token-not-registered',
          errorMessage: 'Not registered',
        },
      ],
      transientFailures: [
        {
          fcmToken: 'retry-token',
          errorCode: 'messaging/server-unavailable',
          errorMessage: 'Unavailable',
        },
      ],
      rawResponse: null,
    }));
    const dependencies = {
      deviceService: {
        findTokensByUser: vi.fn(async () => [
          { fcmToken: 'valid-token' },
          { fcmToken: 'invalid-token' },
          { fcmToken: 'retry-token' },
        ]),
        removeTokens,
      },
      notificationService: { log },
      pushProvider: { sendToDevices },
      logger,
    } as unknown as PushProcessorDependencies;
    const data = makeJobData();
    const job = {
      data,
      attemptsMade: 0,
      updateData,
    } as unknown as Parameters<typeof processPushJob>[0];

    await expect(processPushJob(job, dependencies)).rejects.toThrow(
      'Transient FCM delivery failure for 1 tokens',
    );

    expect(removeTokens).toHaveBeenCalledWith(['invalid-token']);
    expect(updateData).toHaveBeenCalledWith({
      ...data,
      targetTokens: ['retry-token'],
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'SENT',
        error: '2 of 3 FCM deliveries failed',
      }),
    );
  });

  it('logs provider exceptions before BullMQ retries the job', async () => {
    const providerError = new Error('FCM unavailable');
    const log = vi.fn(async () => undefined);
    const dependencies = {
      deviceService: {
        findTokensByUser: vi.fn(async () => [{ fcmToken: 'retry-token' }]),
        removeTokens: vi.fn(async () => undefined),
      },
      notificationService: { log },
      pushProvider: {
        sendToDevices: vi.fn(async () => Promise.reject(providerError)),
      },
      logger,
    } as unknown as PushProcessorDependencies;
    const job = {
      data: makeJobData(),
      attemptsMade: 2,
      updateData: vi.fn(async () => undefined),
    } as unknown as Parameters<typeof processPushJob>[0];

    await expect(processPushJob(job, dependencies)).rejects.toBe(providerError);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'FAILED',
        retryCount: 2,
        error: 'FCM unavailable',
      }),
    );
  });
});
