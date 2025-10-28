import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';

import { DevicePlatform } from '@prisma/client';

import { makeCustomerToken } from '../setup-env';
import { createTestServer, resetDatabase, shutdown } from '../helpers/test-app';

let request: ReturnType<typeof createTestServer>['request'];
let closeServer: () => Promise<void>;

beforeAll(async () => {
  const app = await createTestServer();
  request = app.request;
  closeServer = app.close;
});

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await closeServer();
  await shutdown();
});

describe('Device registration API', () => {
  it('registers a device token for the authenticated user', async () => {
    const response = await request()
      .post('/api/v1/devices/register')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .send({
        fcmToken: 'fcm-token-123',
        platform: DevicePlatform.web
      })
      .expect(201);

    expect(response.body).toHaveProperty('id');
    expect(response.body).toHaveProperty('lastSeenAt');
  });

  it('allows unregistering a device token', async () => {
    await request()
      .post('/api/v1/devices/register')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .send({
        fcmToken: 'fcm-token-to-remove',
        platform: DevicePlatform.android
      })
      .expect(201);

    await request()
      .delete('/api/v1/devices/fcm-token-to-remove')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .expect(204);
  });
});
