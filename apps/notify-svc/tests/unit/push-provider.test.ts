import { describe, expect, it, vi } from 'vitest';
import type { BatchResponse, MulticastMessage, SendResponse } from 'firebase-admin/messaging';

import {
  FCM_MULTICAST_BATCH_SIZE,
  FirebasePushProvider,
  type MessagingClient,
} from '../../src/modules/notifications/push-provider';

const successResponse = (): SendResponse => ({
  success: true,
  messageId: 'message-id',
});

const failureResponse = (code: string): SendResponse => ({
  success: false,
  error: Object.assign(new Error(code), {
    code,
    toJSON: () => ({ code, message: code }),
  }),
});

const batchResponse = (responses: SendResponse[]): BatchResponse => ({
  responses,
  successCount: responses.filter(response => response.success).length,
  failureCount: responses.filter(response => !response.success).length,
});

describe('FirebasePushProvider', () => {
  it('classifies invalid tokens separately from transient delivery failures', async () => {
    const sendEachForMulticast = vi.fn(async () =>
      batchResponse([
        successResponse(),
        failureResponse('messaging/registration-token-not-registered'),
        failureResponse('messaging/server-unavailable'),
      ]),
    );
    const provider = new FirebasePushProvider({ sendEachForMulticast });

    const result = await provider.sendToDevices(
      [{ fcmToken: 'valid-token' }, { fcmToken: 'expired-token' }, { fcmToken: 'retry-token' }],
      { title: 'Title', body: 'Body' },
    );

    expect(result.successCount).toBe(1);
    expect(result.failureCount).toBe(2);
    expect(result.permanentFailures).toEqual([
      expect.objectContaining({
        fcmToken: 'expired-token',
        errorCode: 'messaging/registration-token-not-registered',
      }),
    ]);
    expect(result.transientFailures).toEqual([
      expect.objectContaining({
        fcmToken: 'retry-token',
        errorCode: 'messaging/server-unavailable',
      }),
    ]);
  });

  it('splits multicast delivery into batches of at most 500 tokens', async () => {
    const batchSizes: number[] = [];
    const messaging: MessagingClient = {
      sendEachForMulticast: vi.fn(async (message: MulticastMessage) => {
        batchSizes.push(message.tokens.length);
        return batchResponse(message.tokens.map(() => successResponse()));
      }),
    };
    const provider = new FirebasePushProvider(messaging);
    const tokens = Array.from({ length: FCM_MULTICAST_BATCH_SIZE + 1 }, (_, index) => ({
      fcmToken: `token-${index}`,
    }));

    const result = await provider.sendToDevices(tokens, { title: 'Title', body: 'Body' });

    expect(batchSizes).toEqual([FCM_MULTICAST_BATCH_SIZE, 1]);
    expect(result.successCount).toBe(FCM_MULTICAST_BATCH_SIZE + 1);
    expect(result.failureCount).toBe(0);
  });
});
