import { createServer, type Server as HttpServer } from 'node:http';

import type { PrismaClient } from '#prisma/client';
import { CourierPresenceStore, type Logger } from '@apipedidos/shared';
import Redis from 'ioredis-mock';
import type { Redis as RedisClient } from 'ioredis';
import { io, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AuthClient } from '../../src/modules/auth/auth-client';
import { type OrderRealtimePayload, OrdersGateway } from '../../src/ws/orders-gateway';

const connectedSockets: Socket[] = [];
const httpServers: HttpServer[] = [];

const listen = async (server: HttpServer): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Test server did not expose a TCP port'));
        return;
      }
      resolve(address.port);
    });
  });

const waitForConnection = (socket: Socket): Promise<void> =>
  new Promise((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });

const waitForEvent = <T>(socket: Socket, event: string): Promise<T> =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), 2_000);

    socket.once(event, (payload: T) => {
      clearTimeout(timeout);
      resolve(payload);
    });
  });

const waitForCondition = async (condition: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for condition');
};

afterEach(async () => {
  connectedSockets.splice(0).forEach(socket => socket.disconnect());

  await Promise.all(
    httpServers.splice(0).map(
      server =>
        new Promise<void>((resolve, reject) => {
          server.close(error => {
            if (error) reject(error);
            else resolve();
          });
        }),
    ),
  );
});

describe('OrdersGateway', () => {
  it('registers and removes courier presence with the realtime connection', async () => {
    const logger = {
      debug: vi.fn(),
      warn: vi.fn(),
    } as unknown as Logger;
    const authClient = {
      introspect: vi.fn().mockResolvedValue({
        active: true,
        sub: 401,
        roles: ['COURIER'],
        perms: ['orders:read'],
        courierId: 501,
      }),
    } as unknown as AuthClient;
    const redis = new Redis() as unknown as RedisClient;
    const presence = new CourierPresenceStore(redis);
    const gateway = new OrdersGateway(logger, {} as PrismaClient, authClient, redis);
    const server = createServer();
    httpServers.push(server);
    gateway.initialize(server);
    const port = await listen(server);
    const socket = io(`http://127.0.0.1:${String(port)}`, {
      path: process.env.SOCKET_PATH,
      transports: ['websocket'],
      auth: { token: 'Bearer courier-token' },
    });
    connectedSockets.push(socket);
    await waitForConnection(socket);
    await waitForCondition(async () => (await presence.findOnlineCourierIds([501])).has(501));

    socket.disconnect();

    await waitForCondition(async () => !(await presence.findOnlineCourierIds([501])).has(501));
  });

  it('delivers new order events to sockets associated with the merchant', async () => {
    const logger = {
      debug: vi.fn(),
      warn: vi.fn(),
    } as unknown as Logger;
    const authClient = {
      introspect: vi.fn().mockResolvedValue({
        active: true,
        sub: 301,
        roles: ['MERCHANT'],
        perms: ['orders:read'],
        merchantId: 101,
      }),
    } as unknown as AuthClient;
    const gateway = new OrdersGateway(
      logger,
      {} as PrismaClient,
      authClient,
      new Redis() as unknown as RedisClient,
    );
    const server = createServer();
    httpServers.push(server);
    gateway.initialize(server);
    const port = await listen(server);
    const socket = io(`http://127.0.0.1:${String(port)}`, {
      path: process.env.SOCKET_PATH,
      transports: ['websocket'],
      auth: { token: 'Bearer merchant-token' },
    });
    connectedSockets.push(socket);
    await waitForConnection(socket);

    const payload: OrderRealtimePayload = {
      id: '9001',
      status: 'PLACED',
      customerId: 201,
      merchantId: 101,
      version: 1,
      updatedAt: new Date().toISOString(),
      estimatedDeliveryAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      snapshot: {},
    };
    const createdEvent = waitForEvent<OrderRealtimePayload>(socket, 'order.created');

    gateway.emitToMerchant(101, 'order.created', payload);

    await expect(createdEvent).resolves.toEqual(payload);
  });

  it('delivers new order events to administrator sockets', async () => {
    const logger = {
      debug: vi.fn(),
      warn: vi.fn(),
    } as unknown as Logger;
    const authClient = {
      introspect: vi.fn().mockResolvedValue({
        active: true,
        sub: 1,
        roles: ['ADMIN'],
        perms: ['orders:read'],
      }),
    } as unknown as AuthClient;
    const gateway = new OrdersGateway(
      logger,
      {} as PrismaClient,
      authClient,
      new Redis() as unknown as RedisClient,
    );
    const server = createServer();
    httpServers.push(server);
    gateway.initialize(server);
    const port = await listen(server);
    const socket = io(`http://127.0.0.1:${String(port)}`, {
      path: process.env.SOCKET_PATH,
      transports: ['websocket'],
      auth: { token: 'Bearer admin-token' },
    });
    connectedSockets.push(socket);
    await waitForConnection(socket);

    const payload: OrderRealtimePayload = {
      id: '9002',
      status: 'PLACED',
      customerId: 202,
      merchantId: 102,
      version: 1,
      updatedAt: new Date().toISOString(),
      estimatedDeliveryAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      snapshot: {},
    };
    const createdEvent = waitForEvent<OrderRealtimePayload>(socket, 'order.created');

    gateway.emitToAdmins('order.created', payload);

    await expect(createdEvent).resolves.toEqual(payload);
  });
});
