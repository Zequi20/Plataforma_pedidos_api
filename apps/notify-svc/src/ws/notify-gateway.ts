import type { Server as HttpServer } from 'node:http';

import { Server } from 'socket.io';
import type { Logger } from 'pino';

import { env } from '../env';

export class NotifyGateway {
  private io: Server | undefined;

  constructor(private readonly logger: Logger) {}

  initialize(server: HttpServer): void {
    this.io = new Server(server, {
      path: env.SOCKET_PATH,
      cors: env.SOCKET_CORS_ORIGIN
        ? {
            origin: env.SOCKET_CORS_ORIGIN.split(',').map(origin => origin.trim()),
            credentials: true
          }
        : undefined
    });

    this.io.on('connection', socket => {
      this.logger.debug({ socketId: socket.id }, 'notify socket connected');

      socket.on('notifications.join', ({ userId }: { userId?: string }) => {
        if (!userId) return;
        void socket.join(this.room(userId));
      });

      socket.on('notifications.leave', ({ userId }: { userId?: string }) => {
        if (!userId) return;
        void socket.leave(this.room(userId));
      });

      socket.on('disconnect', reason => {
        this.logger.debug({ socketId: socket.id, reason }, 'notify socket disconnected');
      });
    });
  }

  emitToUser(userId: string, event: string, payload: unknown): void {
    if (!this.io) {
      return;
    }

    this.io.to(this.room(userId)).emit(event, payload);
  }

  private room(userId: string): string {
    return `room:user:${userId}`;
  }
}
