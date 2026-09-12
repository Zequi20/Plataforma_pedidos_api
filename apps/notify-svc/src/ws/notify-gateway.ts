import type { Server as HttpServer } from 'node:http';

import { Server, type Socket } from 'socket.io';
import type { Logger } from 'pino';

import { env } from '../env';
import type { AuthClient, IntrospectResponse } from '../modules/auth/auth-client';

interface NotificationsJoinPayload {
  userId?: number | string;
}

interface SocketAck {
  (result: { ok: boolean; error?: string }): void;
}

interface NotifySocketData {
  userId?: number;
}

type NotifySocket = Socket<
  Record<string, never>,
  Record<string, never>,
  Record<string, never>,
  NotifySocketData
>;

export class NotifyGateway {
  private io:
    | Server<
        Record<string, never>,
        Record<string, never>,
        Record<string, never>,
        NotifySocketData
      >
    | undefined;

  constructor(
    private readonly logger: Logger,
    private readonly authClient: AuthClient,
  ) {}

  initialize(server: HttpServer): void {
    this.io = new Server(server, {
      path: env.SOCKET_PATH,
      cors: env.SOCKET_CORS_ORIGIN
        ? {
            origin: env.SOCKET_CORS_ORIGIN.split(',').map(origin => origin.trim()),
            credentials: true,
          }
        : undefined,
    });

    this.io.use((socket, next) => {
      void this.authenticateSocket(socket)
        .then(userId => {
          if (userId === undefined) {
            next(new Error('Unauthorized'));
            return;
          }

          socket.data.userId = userId;
          next();
        })
        .catch((error: unknown) => {
          this.logger.warn({ error }, 'Notify socket authentication failed');
          next(new Error('Unauthorized'));
        });
    });

    this.io.on('connection', socket => {
      const userId = this.requireSocketUser(socket);
      void socket.join(this.room(String(userId)));
      this.logger.debug({ socketId: socket.id, userId }, 'notify socket connected');

      socket.on(
        'notifications.join',
        (payload: NotificationsJoinPayload | undefined, ack?: SocketAck) => {
          this.joinUserRoom(socket, payload, ack);
        },
      );

      socket.on(
        'notifications.leave',
        (payload: NotificationsJoinPayload | undefined, ack?: SocketAck) => {
          this.leaveUserRoom(socket, payload, ack);
        },
      );

      socket.on('disconnect', reason => {
        this.logger.debug({ socketId: socket.id, reason }, 'notify socket disconnected');
      });
    });
  }

  emitToUser(userId: number, event: string, payload: unknown): void {
    if (!this.io) {
      return;
    }

    this.io.to(this.room(String(userId))).emit(event, payload);
  }

  private joinUserRoom(
    socket: NotifySocket,
    payload: NotificationsJoinPayload | undefined,
    ack?: SocketAck,
  ): void {
    const requestedUserId = this.parseUserId(payload);
    const currentUserId = this.requireSocketUser(socket);
    if (requestedUserId === undefined || requestedUserId !== currentUserId) {
      this.respond(ack, { ok: false, error: 'Forbidden' });
      return;
    }

    // Socket.IO accepts both synchronous and Promise-returning adapters for
    // room membership. The operation is local and idempotent, so acknowledge
    // after dispatching it without relying on an adapter-specific return type.
    void socket.join(this.room(String(currentUserId)));
    this.respond(ack, { ok: true });
  }

  private leaveUserRoom(
    socket: NotifySocket,
    payload: NotificationsJoinPayload | undefined,
    ack?: SocketAck,
  ): void {
    const requestedUserId = this.parseUserId(payload);
    const currentUserId = this.requireSocketUser(socket);
    if (requestedUserId === undefined || requestedUserId !== currentUserId) {
      this.respond(ack, { ok: false, error: 'Forbidden' });
      return;
    }

    void socket.leave(this.room(String(currentUserId)));
    this.respond(ack, { ok: true });
  }

  private respond(ack: SocketAck | undefined, result: { ok: boolean; error?: string }): void {
    ack?.(result);
  }

  private parseUserId(payload: NotificationsJoinPayload | undefined): number | undefined {
    const raw = payload?.userId;
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw === 'number') {
      return Number.isInteger(raw) && raw > 0 ? raw : undefined;
    }
    if (!/^\d+$/.test(raw.trim())) return undefined;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  }

  private async authenticateSocket(socket: NotifySocket): Promise<number | undefined> {
    const token = this.extractToken(socket);
    if (!token) return undefined;

    const introspection = await this.authClient.introspect(token);
    return this.toUserId(introspection);
  }

  private extractToken(socket: NotifySocket): string | undefined {
    const fromAuth = parseBearerToken(
      (socket.handshake.auth as { token?: unknown } | undefined)?.token,
    );
    if (fromAuth) return fromAuth;

    const authorization = socket.handshake.headers.authorization;
    const fromHeader = parseBearerToken(
      Array.isArray(authorization) ? authorization[0] : authorization,
    );
    if (fromHeader) return fromHeader;

    const tokenQuery = socket.handshake.query.token;
    const firstQuery = Array.isArray(tokenQuery) ? tokenQuery[0] : tokenQuery;
    return parseBearerToken(firstQuery);
  }

  private toUserId(introspection: IntrospectResponse): number | undefined {
    if (!introspection.active || !Number.isInteger(introspection.sub)) {
      return undefined;
    }
    return introspection.sub > 0 ? introspection.sub : undefined;
  }

  private requireSocketUser(socket: NotifySocket): number {
    const userId = socket.data.userId;
    if (userId === undefined) {
      throw new Error('Notify socket user missing');
    }
    return userId;
  }

  private room(userId: string): string {
    return `room:user:${userId}`;
  }
}

const parseBearerToken = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;

  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const [scheme, token, ...rest] = trimmed.split(/\s+/);
  if (rest.length > 0) return undefined;
  if (token) {
    return scheme.toLowerCase() === 'bearer' ? token : undefined;
  }
  return scheme;
};
