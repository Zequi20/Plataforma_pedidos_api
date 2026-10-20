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

  // Public sign-up only creates customers, so admins are promoted directly in the database
  // and staff accounts are registered with an admin session.
  const registerUser = async (
    overrides?: Partial<{ email: string; password: string; role: string; merchantId: number }>,
  ): Promise<RegisterResponse> => {
    if (overrides?.role === 'ADMIN') {
      const admin = await registerUser({ ...overrides, role: undefined });
      const adminRole = await prisma.role.findUniqueOrThrow({ where: { name: 'ADMIN' } });
      await prisma.userRole.create({
        data: { userId: Number(admin.user.id), roleId: adminRole.id },
      });
      return admin;
    }

    const payload = {
      email: overrides?.email ?? `user-${randomUUID()}@example.com`,
      password: overrides?.password ?? 'Sup3rS3cret!',
      role: overrides?.role ?? undefined,
      merchantId: overrides?.merchantId,
    };
    const needsAdmin =
      (payload.role !== undefined && payload.role !== 'CUSTOMER') ||
      payload.merchantId !== undefined;

    const call = requestFn().post('/api/v1/auth/register').set('content-type', 'application/json');
    if (needsAdmin) {
      const admin = await registerUser({ role: 'ADMIN' });
      call.set('authorization', `Bearer ${admin.tokens.accessToken}`);
    }

    const response = await call.send(payload).expect(201);
    return response.body as RegisterResponse;
  };

  it('replays public registration only after checking current credentials and account state', async () => {
    const body = { email: 'replay-customer@example.test', password: 'FictitiousPassword123!' };
    const register = () =>
      requestFn()
        .post('/api/v1/auth/register')
        .set('idempotency-key', 'public-registration')
        .send(body);
    const first = await register();
    expect(first.status).toBe(201);
    const retry = await register();
    expect(retry.status).toBe(201);
    expect(retry.headers['x-idempotent-replay']).toBe('true');
    expect(retry.body).toEqual(first.body);
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.outboxEvent.count()).toBe(1);
    await prisma.user.update({
      where: { id: Number(first.body.user.id) },
      data: { isActive: false },
    });
    expect((await register()).status).toBe(403);
  });

  it('never replays login or refresh credentials after revocation', async () => {
    const credentials = { email: 'login-replay@example.test', password: 'FictitiousPassword123!' };
    const user = await registerUser(credentials);
    const login = () =>
      requestFn().post('/api/v1/auth/login').set('idempotency-key', 'login').send(credentials);
    expect((await login()).status).toBe(200);
    await prisma.user.update({ where: { id: Number(user.user.id) }, data: { isActive: false } });
    expect((await login()).status).toBe(403);
    const refresh = await requestFn()
      .post('/api/v1/auth/refresh')
      .set('idempotency-key', 'refresh')
      .send({ refreshToken: 'invalid-refresh-token' });
    expect(refresh.status).toBeGreaterThanOrEqual(400);
  });

  it('isolates protected replay by current authenticated user', async () => {
    const firstUser = await registerUser();
    const secondUser = await registerUser();
    const update = (token: string) =>
      requestFn()
        .patch('/api/v1/auth/me')
        .set('authorization', `Bearer ${token}`)
        .set('idempotency-key', 'profile-update')
        .send({ nickname: 'Fictitious nickname' });
    const first = await update(firstUser.tokens.accessToken);
    expect(first.status).toBe(200);
    const second = await update(secondUser.tokens.accessToken);
    expect(second.status).toBe(200);
    expect(second.body.id).not.toBe(first.body.id);
    expect((await update(firstUser.tokens.accessToken)).headers['x-idempotent-replay']).toBe(
      'true',
    );
    await prisma.user.update({
      where: { id: Number(firstUser.user.id) },
      data: { isActive: false },
    });
    expect((await update(firstUser.tokens.accessToken)).status).toBe(401);
  });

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
    // JWT claims can be identical when both issuances occur within the same second.
    expect(loginBody.tokens.accessToken).toBeTypeOf('string');
    expect(loginBody.tokens.refreshToken).not.toBe(registerBody.tokens.refreshToken);

    const events = await prisma.outboxEvent.findMany({
      where: { type: 'auth.user.registered' },
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.aggregateId).toBe(String(registerBody.user.id));
  });

  it('rejects anonymous registration of staff roles', async () => {
    const email = `admin-${randomUUID()}@example.com`;

    await requestFn()
      .post('/api/v1/auth/register')
      .set('content-type', 'application/json')
      .send({ email, password: 'Sup3rS3cret!', role: 'ADMIN' })
      .expect(403);

    const persisted = await prisma.user.findUnique({ where: { email } });
    expect(persisted).toBeNull();
  });

  it('rejects registering a courier with a merchant association', async () => {
    const email = `courier-${randomUUID()}@example.com`;
    const admin = await registerUser({ role: 'ADMIN' });

    await requestFn()
      .post('/api/v1/auth/register')
      .set('authorization', `Bearer ${admin.tokens.accessToken}`)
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

  it('lets a customer edit their profile and delete their account', async () => {
    const customer = await registerUser({ password: 'Sup3rS3cret!' });
    const auth = `Bearer ${customer.tokens.accessToken}`;

    const updated = await requestFn()
      .patch('/api/v1/auth/me')
      .set('authorization', auth)
      .set('content-type', 'application/json')
      .send({ nickname: 'Ana', phone: '0981123456' })
      .expect(200);
    expect(updated.body).toMatchObject({ nickname: 'Ana', phone: '0981123456' });

    await requestFn().delete('/api/v1/auth/me').set('authorization', auth).expect(204);

    const record = await prisma.user.findUniqueOrThrow({ where: { id: Number(customer.user.id) } });
    expect(record).toMatchObject({ isActive: false, nickname: null, phone: null });
    expect(record.email).not.toBe(customer.user.email);
    expect(record.deletedAt).not.toBeNull();

    await requestFn().get('/api/v1/auth/me').set('authorization', auth).expect(401);
    await requestFn()
      .post('/api/v1/auth/refresh')
      .set('content-type', 'application/json')
      .send({ refreshToken: customer.tokens.refreshToken })
      .expect(401);
    await requestFn()
      .post('/api/v1/auth/login')
      .set('content-type', 'application/json')
      .send({ email: customer.user.email, password: 'Sup3rS3cret!' })
      .expect(401);

    const deletedEvent = await prisma.outboxEvent.findFirst({
      where: { type: 'auth.user.deleted' },
    });
    expect(deletedEvent?.aggregateId).toBe(String(customer.user.id));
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

  it('resets the password with the emailed 6-digit code', async () => {
    const register = await registerUser({ password: 'Sup3rS3cret!' });

    await requestFn()
      .post('/api/v1/auth/password/reset/request')
      .set('content-type', 'application/json')
      .send({ email: register.user.email })
      .expect(202);

    const resetEvent = await prisma.outboxEvent.findFirstOrThrow({
      where: { type: 'auth.user.password_reset_requested' },
      orderBy: { createdAt: 'desc' },
    });
    const { resetCode } = resetEvent.payload as unknown as { resetCode: string };
    expect(resetCode).toMatch(/^\d{6}$/);
    const wrongCode = resetCode === '000000' ? '000001' : '000000';

    await requestFn()
      .post('/api/v1/auth/password/reset/confirm')
      .set('content-type', 'application/json')
      .send({ email: register.user.email, code: wrongCode, newPassword: 'N3wSup3rS3cret!' })
      .expect(400);

    await requestFn()
      .post('/api/v1/auth/password/reset/confirm')
      .set('content-type', 'application/json')
      .send({ email: register.user.email, code: resetCode, newPassword: 'N3wSup3rS3cret!' })
      .expect(204);

    await requestFn()
      .post('/api/v1/auth/login')
      .set('content-type', 'application/json')
      .send({ email: register.user.email, password: 'N3wSup3rS3cret!' })
      .expect(200);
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
      resetCode: string;
    };

    expect(payload?.resetCode).toMatch(/^\d{6}$/);
    expect(payload).not.toHaveProperty('resetToken');

    await requestFn()
      .post('/api/v1/auth/password/reset/confirm')
      .set('content-type', 'application/json')
      .send({ email: register.user.email, code: payload.resetCode, newPassword })
      .expect(204);

    await requestFn()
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
