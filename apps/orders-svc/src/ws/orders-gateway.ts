import type { Server as HttpServer } from 'node:http';

import { Server } from 'socket.io';
import type { Logger } from '@apipedidos/shared';

import { env } from '../env';

export interface OrderRealtimePayload {
  id: string;
  status: string;
  customerId: string;
  merchantId: string;
  courierId?: string | null;
  version: number;
  updatedAt: string;
  snapshot: unknown;
}

export class OrdersGateway {
  private io: Server | undefined;

  constructor(private readonly logger: Logger) {}

  initialize(httpServer: HttpServer): void {
    this.io = new Server(httpServer, {
      path: env.SOCKET_PATH,
      cors: env.SOCKET_CORS_ORIGIN
        ? {
            origin: env.SOCKET_CORS_ORIGIN.split(',').map(origin => origin.trim()),
            credentials: true
          }
        : undefined
    });

    this.io.on('connection', socket => {
      this.logger.debug({ socketId: socket.id }, 'Socket connected');

      socket.on('orders.join', ({ orderId }: { orderId?: string }) => {
        if (!orderId) {
          return;
        }
        void socket.join(`room:order:${orderId}`);
      });

      socket.on('users.join', ({ userId }: { userId?: string }) => {
        if (!userId) {
          return;
        }
        void socket.join(`room:user:${userId}`);
      });

      socket.on('orders.leave', ({ orderId }: { orderId?: string }) => {
        if (!orderId) {
          return;
        }
        void socket.leave(`room:order:${orderId}`);
      });

      socket.on('users.leave', ({ userId }: { userId?: string }) => {
        if (!userId) {
          return;
        }
        void socket.leave(`room:user:${userId}`);
      });

      socket.on('disconnect', reason => {
        this.logger.debug({ socketId: socket.id, reason }, 'Socket disconnected');
      });
    });
  }

  emitToOrder(orderId: string, event: string, payload: OrderRealtimePayload): void {
    if (!this.io) {
      return;
    }
    this.io.to(`room:order:${orderId}`).emit(event, payload);
  }

  emitToUser(userId: string, event: string, payload: OrderRealtimePayload): void {
    if (!this.io) {
      return;
    }
    this.io.to(`room:user:${userId}`).emit(event, payload);
  }
}
