import type { PrismaClient } from '#prisma/client';
import Redis from 'ioredis-mock';
import type { Redis as RedisClient } from 'ioredis';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

// The legal identity is read when the routes are registered.
vi.stubEnv('LEGAL_BRAND_NAME', 'El Ponce');
vi.stubEnv('LEGAL_ENTITY_NAME', 'Ponce S.A.');
vi.stubEnv('LEGAL_CONTACT_EMAIL', 'privacidad@example.com');

const buildApp = async () => {
  const { createApp } = await import('../src/server');
  return createApp({
    logger: pino({ level: 'silent' }),
    prisma: {} as PrismaClient,
    redis: new Redis() as unknown as RedisClient,
  });
};

describe('legal routes', () => {
  it('serves the privacy policy at the root, outside /api/v1', async () => {
    const response = await request(await buildApp()).get('/legal/privacidad');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.headers['content-security-policy']).toContain("form-action 'self'");
    expect(response.text).toContain('Ponce S.A.');
  });

  it('serves the deletion form', async () => {
    const response = await request(await buildApp()).get('/legal/eliminar-cuenta');

    expect(response.status).toBe(200);
    expect(response.text).toContain('Solicitar eliminación');
  });

  it('keeps the admin endpoints behind authentication', async () => {
    const response = await request(await buildApp()).get('/api/v1/account-deletion-requests');

    expect(response.status).toBe(401);
  });
});
