import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';

import { DevicePlatform } from '#prisma/client';

import { makeCustomerToken, makeOtherCustomerToken } from '../setup-env';
import { createTestServer, getPrisma, resetDatabase, shutdown } from '../helpers/test-app';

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
        platform: DevicePlatform.web,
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
        platform: DevicePlatform.android,
      })
      .expect(201);

    await request()
      .delete('/api/v1/devices/fcm-token-to-remove')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .expect(204);
  });

  it('does not allow an authenticated user to unregister another user device', async () => {
    await request()
      .post('/api/v1/devices/register')
      .set('authorization', `Bearer ${makeOtherCustomerToken()}`)
      .send({
        fcmToken: 'fcm-token-owned-by-another-user',
        platform: DevicePlatform.android,
      })
      .expect(201);

    await request()
      .delete('/api/v1/devices/fcm-token-owned-by-another-user')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .expect(204);

    const prisma = await getPrisma();
    const device = await prisma.deviceToken.findUnique({
      where: { fcmToken: 'fcm-token-owned-by-another-user' },
    });

    expect(device).not.toBeNull();
    expect(device?.userId).toBe(202);
  });
});
