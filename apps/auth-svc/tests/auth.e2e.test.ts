import { randomUUID } from 'node:crypto';

import { describe, beforeAll, afterAll, beforeEach, expect, it } from 'vitest';

import type { PrismaClient } from '#prisma/client';
import type { SuperTest, Test } from 'supertest';

import { createTestApp, resetState, shutdown } from './helpers/test-context';

interface RegisterResponse {
  user: {
    id: string;
    email: string;
    roles: string[];
    permissions: string[];
  };
  tokens: {
    accessToken: string;
    refreshToken: string;
  };
}

describe('Auth service flows', () => {
  let prisma: PrismaClient;
  let requestFn: () => SuperTest<Test>;

  beforeAll(async () => {
    const context = await createTestApp();
    prisma = context.prisma;
    requestFn = context.request;
  });

  beforeEach(async () => {
    await resetState();
  });

  afterAll(async () => {
    await shutdown();
  });

  const registerUser = async (
    overrides?: Partial<{ email: string; password: string; role: string; merchantId: number }>,
  ) => {
    const payload = {
      email: overrides?.email ?? `user-${randomUUID()}@example.com`,
      password: overrides?.password ?? 'Sup3rS3cret!',
      role: overrides?.role ?? undefined,
      merchantId: overrides?.merchantId,
    };

    const response = await requestFn()
      .post('/api/v1/auth/register')
      .set('content-type', 'application/json')
      .send(payload)
      .expect(201);

    return response.body as RegisterResponse;
  };

  it('registers and logs in a user', async () => {
    const credentials = { email: `user-${randomUUID()}@example.com`, password: 'Sup3rS3cret!' };

    const registerRes = await requestFn()
      .post('/api/v1/auth/register')
      .set('content-type', 'application/json')
      .send(credentials)
      .expect(201);

    const registerBody = registerRes.body as RegisterResponse;
    expect(registerBody.user.email).toBe(credentials.email.toLowerCase());
    expect(registerBody.user.roles).toContain('CUSTOMER');
    expect(registerBody.user.permissions).toContain('auth.users:read');
    expect(registerBody.tokens.accessToken).toBeTypeOf('string');
    expect(registerBody.tokens.refreshToken).toBeTypeOf('string');

    const usersRes = await requestFn()
      .get(`/api/v1/users?userId=${registerBody.user.id}`)
      .set('authorization', `Bearer ${registerBody.tokens.accessToken}`)
      .expect(200);

    expect(usersRes.body.data).toHaveLength(1);
    expect(usersRes.body.data[0]?.id).toBe(registerBody.user.id);

    const loginRes = await requestFn()
      .post('/api/v1/auth/login')
      .set('content-type', 'application/json')
      .send(credentials)
      .expect(200);

    const loginBody = loginRes.body as RegisterResponse;
    expect(loginBody.user.email).toBe(credentials.email.toLowerCase());
    expect(loginBody.tokens.accessToken).not.toBe(registerBody.tokens.accessToken);
    expect(loginBody.tokens.refreshToken).not.toBe(registerBody.tokens.refreshToken);

    const events = await prisma.outboxEvent.findMany({
      where: { type: 'auth.user.registered' },
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.aggregateId).toBe(registerBody.user.id);
  });

  it('rejects registering a courier with a merchant association', async () => {
    const email = `courier-${randomUUID()}@example.com`;

    await requestFn()
      .post('/api/v1/auth/register')
      .set('content-type', 'application/json')
      .send({
        email,
        password: 'Sup3rS3cret!',
        role: 'COURIER',
        merchantId: 1,
      })
      .expect(400);

    const persisted = await prisma.user.findUnique({ where: { email } });
    expect(persisted).toBeNull();
  });

  it('lets a courier update only their own availability', async () => {
    const registered = await registerUser({ role: 'COURIER' });
    const courier = await prisma.courier.findUnique({
      where: { userId: Number(registered.user.id) },
    });
    expect(courier).not.toBeNull();

    const updated = await requestFn()
      .patch(`/api/v1/couriers/${String(courier!.id)}`)
      .set('authorization', `Bearer ${registered.tokens.accessToken}`)
      .set('content-type', 'application/json')
      .send({ available: false, isOnline: false })
      .expect(200);

    expect(updated.body.available).toBe(false);

    await requestFn()
      .patch(`/api/v1/couriers/${String(courier!.id)}`)
      .set('authorization', `Bearer ${registered.tokens.accessToken}`)
      .set('content-type', 'application/json')
      .send({ name: 'Unauthorized rename' })
      .expect(403);
  });

  it('lets a merchant manage its own idempotent favorite courier registry', async () => {
    const admin = await registerUser({ role: 'ADMIN' });
    const merchantResponse = await requestFn()
      .post('/api/v1/merchants')
      .set('authorization', `Bearer ${admin.tokens.accessToken}`)
      .set('content-type', 'application/json')
      .send({ name: `Merchant ${randomUUID()}` })
      .expect(201);
    const merchantId = merchantResponse.body.id as number;
    const merchant = await registerUser({ role: 'MERCHANT', merchantId });
    const courierUser = await registerUser({ role: 'COURIER' });
    const courier = await prisma.courier.findUnique({
      where: { userId: Number(courierUser.user.id) },
    });
    expect(courier).not.toBeNull();

    await requestFn()
      .put(`/api/v1/merchants/${merchantId}/favorite-couriers/${courier!.id}`)
      .set('authorization', `Bearer ${merchant.tokens.accessToken}`)
      .expect(200);
    await requestFn()
      .put(`/api/v1/merchants/${merchantId}/favorite-couriers/${courier!.id}`)
      .set('authorization', `Bearer ${merchant.tokens.accessToken}`)
      .expect(200);

    const list = await requestFn()
      .get(`/api/v1/merchants/${merchantId}/favorite-couriers`)
      .set('authorization', `Bearer ${merchant.tokens.accessToken}`)
      .expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({
      merchantId,
      courier: { id: courier!.id },
    });

    await requestFn()
      .delete(`/api/v1/merchants/${merchantId}/favorite-couriers/${courier!.id}`)
      .set('authorization', `Bearer ${merchant.tokens.accessToken}`)
      .expect(204);
    await requestFn()
      .delete(`/api/v1/merchants/${merchantId}/favorite-couriers/${courier!.id}`)
      .set('authorization', `Bearer ${merchant.tokens.accessToken}`)
      .expect(204);
  });

  it('deactivates a user and revokes refresh tokens', async () => {
    const admin = await registerUser({ role: 'ADMIN' });
    const target = await registerUser();
    const targetUserId = Number(target.user.id);

    await requestFn()
      .delete(`/api/v1/users/${target.user.id}`)
      .set('authorization', `Bearer ${admin.tokens.accessToken}`)
      .expect(204);

    const userRecord = await prisma.user.findUnique({ where: { id: targetUserId } });
    expect(userRecord?.isActive).toBe(false);

    const refreshTokens = await prisma.refreshToken.findMany({ where: { userId: targetUserId } });
    expect(refreshTokens).toHaveLength(1);
    expect(refreshTokens.every(token => token.isRevoked)).toBe(true);

    await requestFn()
      .post('/api/v1/auth/login')
      .set('content-type', 'application/json')
      .send({ email: target.user.email, password: 'Sup3rS3cret!' })
      .expect(403);
  });

  it('reactivates a user', async () => {
    const admin = await registerUser({ role: 'ADMIN' });
    const target = await registerUser();
    const targetUserId = Number(target.user.id);

    await requestFn()
      .delete(`/api/v1/users/${target.user.id}`)
      .set('authorization', `Bearer ${admin.tokens.accessToken}`)
      .expect(204);

    await requestFn()
      .post(`/api/v1/users/${target.user.id}/reactivate`)
      .set('authorization', `Bearer ${admin.tokens.accessToken}`)
      .expect(204);

    const userRecord = await prisma.user.findUnique({ where: { id: targetUserId } });
    expect(userRecord?.isActive).toBe(true);

    await requestFn()
      .post('/api/v1/auth/login')
      .set('content-type', 'application/json')
      .send({ email: target.user.email, password: 'Sup3rS3cret!' })
      .expect(200);
  });

  it('allows an administrator to change a user password and revokes refresh tokens', async () => {
    const originalPassword = 'Sup3rS3cret!';
    const newPassword = 'N3wAdm1nPassword!';
    const admin = await registerUser({ role: 'ADMIN' });
    const target = await registerUser({ password: originalPassword });
    const targetUserId = Number(target.user.id);

    await requestFn()
      .patch(`/api/v1/users/${target.user.id}/password`)
      .set('authorization', `Bearer ${target.tokens.accessToken}`)
      .set('content-type', 'application/json')
      .send({ newPassword })
      .expect(403);

    await requestFn()
      .patch(`/api/v1/users/${target.user.id}/password`)
      .set('authorization', `Bearer ${admin.tokens.accessToken}`)
      .set('content-type', 'application/json')
      .send({ newPassword: 'short' })
      .expect(400);

    await requestFn()
      .patch(`/api/v1/users/${target.user.id}/password`)
      .set('authorization', `Bearer ${admin.tokens.accessToken}`)
      .set('content-type', 'application/json')
      .send({ newPassword })
      .expect(204);

    const refreshTokens = await prisma.refreshToken.findMany({
      where: { userId: targetUserId },
    });
    expect(refreshTokens).toHaveLength(1);
    expect(refreshTokens.every(token => token.isRevoked)).toBe(true);

    await requestFn()
      .post('/api/v1/auth/login')
      .set('content-type', 'application/json')
      .send({ email: target.user.email, password: originalPassword })
      .expect(401);

    await requestFn()
      .post('/api/v1/auth/login')
      .set('content-type', 'application/json')
      .send({ email: target.user.email, password: newPassword })
      .expect(200);
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const { tokens } = await registerUser();

    const firstRefresh = await requestFn()
      .post('/api/v1/auth/refresh')
      .set('content-type', 'application/json')
      .send({ refreshToken: tokens.refreshToken })
      .expect(200);

    const refreshedTokens = firstRefresh.body as {
      accessToken: string;
      refreshToken: string;
    };

    await requestFn()
      .post('/api/v1/auth/refresh')
      .set('content-type', 'application/json')
      .send({ refreshToken: tokens.refreshToken })
      .expect(401);

    await requestFn()
      .post('/api/v1/auth/refresh')
      .set('content-type', 'application/json')
      .send({ refreshToken: refreshedTokens.refreshToken })
      .expect(401);

    const persisted = await prisma.refreshToken.findMany();
    expect(persisted.every(token => token.isRevoked)).toBe(true);
  });

  it('completes password reset flow end-to-end', async () => {
    const originalPassword = 'Sup3rS3cret!';
    const newPassword = 'N3wSup3rS3cret!';
    const register = await registerUser({ password: originalPassword });

    await requestFn()
      .post('/api/v1/auth/login')
      .set('content-type', 'application/json')
      .send({ email: register.user.email, password: originalPassword })
      .expect(200);

    await requestFn()
      .post('/api/v1/auth/password/reset/request')
      .set('content-type', 'application/json')
      .send({ email: register.user.email })
      .expect(202);

    const resetEvent = await prisma.outboxEvent.findFirst({
      where: { type: 'auth.user.password_reset_requested' },
      orderBy: { createdAt: 'desc' },
    });

    expect(resetEvent).not.toBeNull();

    const payload = resetEvent?.payload as unknown as {
      resetToken: string;
    };

    expect(payload?.resetToken).toBeDefined();

    await requestFn()
      .post('/api/v1/auth/password/reset/confirm')
      .set('content-type', 'application/json')
      .send({ token: payload.resetToken, newPassword })
      .expect(204);

    await request()
      .post('/api/v1/auth/login')
      .set('content-type', 'application/json')
      .send({ email: register.user.email, password: originalPassword })
      .expect(401);

    const loginAfterReset = await requestFn()
      .post('/api/v1/auth/login')
      .set('content-type', 'application/json')
      .send({ email: register.user.email, password: newPassword })
      .expect(200);

    expect(loginAfterReset.body.user.email).toBe(register.user.email);
  });
});
