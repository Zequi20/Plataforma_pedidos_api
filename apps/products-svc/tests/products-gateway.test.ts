import { createServer, type Server as HttpServer } from 'node:http';

import type { Logger } from '@apipedidos/shared';
import { io, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AuthClient } from '../src/modules/auth/auth-client';
import { type CatalogUpdatedPayload, ProductsGateway } from '../src/ws/products-gateway';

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

afterEach(async () => {
  connectedSockets.splice(0).forEach(socket => socket.disconnect());
  await Promise.all(
    httpServers.splice(0).map(
      server =>
        new Promise<void>((resolve, reject) => {
          server.close(error => (error ? reject(error) : resolve()));
        }),
    ),
  );
});

describe('ProductsGateway', () => {
  it('publishes catalog availability changes to authenticated customers', async () => {
    const logger = { debug: vi.fn(), warn: vi.fn() } as unknown as Logger;
    const authClient = {
      introspect: vi.fn().mockResolvedValue({
        active: true,
        sub: 201,
        roles: ['CUSTOMER'],
        perms: ['products:read'],
      }),
    } as unknown as AuthClient;
    const gateway = new ProductsGateway(logger, authClient);
    const server = createServer();
    httpServers.push(server);
    gateway.initialize(server);
    const port = await listen(server);
    const socket = io(`http://127.0.0.1:${String(port)}`, {
      path: process.env.SOCKET_PATH,
      transports: ['websocket'],
      auth: { token: 'Bearer customer-token' },
    });
    connectedSockets.push(socket);
    await waitForConnection(socket);

    const payload: CatalogUpdatedPayload = {
      action: 'UPDATED',
      merchantId: 10,
      productId: 1,
      available: false,
      availabilityStatus: 'OUT_OF_STOCK',
      updatedAt: '2026-08-01T12:00:00.000Z',
    };
    const event = waitForEvent<CatalogUpdatedPayload>(socket, 'catalog.updated');

    gateway.emitCatalogUpdated(payload);

    await expect(event).resolves.toEqual(payload);
  });
});
