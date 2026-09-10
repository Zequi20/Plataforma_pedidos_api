import type { Server as HttpServer } from 'node:http';
import type { PrismaClient } from '#prisma/client';
import type { Redis } from 'ioredis';

import { Server, type Socket } from 'socket.io';
import {
  hasPermission,
  CourierPresenceStore,
  DEFAULT_COURIER_PRESENCE_TTL_SECONDS,
  listPermissionsForRoles,
  type AuthenticatedUser,
  type Logger,
  type Permission,
  type RoleName,
} from '@apipedidos/shared';

import { env } from '../env';
import type { AuthClient, IntrospectResponse } from '../modules/auth/auth-client';

export interface OrderRealtimePayload {
  id: string;
  status: string;
  customerId: number;
  merchantId: number | null;
  courierId?: number | null;
  version: number;
  updatedAt: string;
  estimatedDeliveryAt: string;
  snapshot: unknown;
  deleted?: boolean;
  deletedAt?: string;
}

export interface CourierLocationRealtimePayload {
  orderId: string;
  courierId: number;
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  heading?: number;
  speedMetersPerSecond?: number;
  capturedAt: string;
  receivedAt: string;
}

export interface CourierOfferRealtimePayload {
  id: number;
  orderId: string;
  courierId: number;
  status: string;
  round: number;
  sequence: number;
  merchantFavorite: boolean;
  offeredAt: string;
  expiresAt: string;
  respondedAt: string | null;
  serverNow: string;
  snapshot?: unknown;
}

interface OrdersJoinPayload {
  orderId?: number | string;
}

interface UsersJoinPayload {
  userId?: number | string;
}

interface SocketAck {
  (result: { ok: boolean; error?: string }): void;
}

type EmptyEvents = Record<string, never>;
type GatewaySocket = Socket<EmptyEvents, EmptyEvents, EmptyEvents, GatewaySocketData>;

interface GatewaySocketData {
  user?: AuthenticatedUser;
}

const ALL_ROLES: RoleName[] = ['ADMIN', 'MERCHANT', 'COURIER', 'CUSTOMER'];
const KNOWN_ROLES = new Set<RoleName>(ALL_ROLES);
const KNOWN_PERMISSIONS = new Set<Permission>(listPermissionsForRoles(ALL_ROLES));

const isRoleName = (value: string): value is RoleName => KNOWN_ROLES.has(value as RoleName);
const isPermission = (value: string): value is Permission =>
  KNOWN_PERMISSIONS.has(value as Permission);

const toOptionalPositiveInteger = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }

  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }

  return undefined;
};

const parseBearerToken = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  const [scheme, token, ...rest] = trimmed.split(/\s+/);
  if (rest.length > 0) {
    return undefined;
  }

  if (token) {
    return scheme.toLowerCase() === 'bearer' ? token : undefined;
  }

  return scheme;
};

const coerceRoles = (payload: { roles?: string[]; role?: string }): RoleName[] => {
  const fromList = (payload.roles ?? []).filter(isRoleName);
  if (fromList.length > 0) {
    return fromList;
  }

  if (payload.role && isRoleName(payload.role)) {
    return [payload.role];
  }

  return ['CUSTOMER'];
};

const coercePermissions = (perms?: string[]): Permission[] => {
  if (!perms) {
    return [];
  }

  return perms.filter(isPermission);
};

const toSocketUser = (introspection: IntrospectResponse): AuthenticatedUser | undefined => {
  if (!introspection.active) {
    return undefined;
  }

  const roles = coerceRoles(introspection);
  const primaryRole = roles[0] ?? 'CUSTOMER';
  const merchantId = toOptionalPositiveInteger(introspection.merchantId);
  const courierId = toOptionalPositiveInteger(introspection.courierId);

  return {
    id: introspection.sub,
    role: primaryRole,
    roles,
    permissions: coercePermissions(introspection.perms),
    email: introspection.email,
    merchantId,
    courierId,
  };
};

export class OrdersGateway {
  private io: Server<EmptyEvents, EmptyEvents, EmptyEvents, GatewaySocketData> | undefined;
  private readonly courierPresence: CourierPresenceStore;

  constructor(
    private readonly logger: Logger,
    private readonly prisma: PrismaClient,
    private readonly authClient: AuthClient,
    redis: Redis,
    private readonly courierPresenceTtlSeconds = DEFAULT_COURIER_PRESENCE_TTL_SECONDS,
  ) {
    this.courierPresence = new CourierPresenceStore(redis, courierPresenceTtlSeconds);
  }

  initialize(httpServer: HttpServer): void {
    this.io = new Server<EmptyEvents, EmptyEvents, EmptyEvents, GatewaySocketData>(httpServer, {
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
        .then(user => {
          if (!user) {
            next(new Error('Unauthorized'));
            return;
          }

          socket.data.user = user;
          next();
        })
        .catch((error: unknown) => {
          this.logger.warn({ error }, 'Socket authentication failed');
          next(new Error('Unauthorized'));
        });
    });

    this.io.on('connection', socket => {
      const user = this.requireSocketUser(socket);
      void socket.join(this.userRoom(user.id));
      if (user.merchantId) {
        void socket.join(this.merchantRoom(user.merchantId));
      }
      if (user.courierId) {
        void socket.join(this.courierRoom(user.courierId));
        this.trackCourierPresence(socket, user.courierId);
      }
      if (user.roles.includes('ADMIN')) {
        void socket.join(this.adminRoom());
      }
      this.logger.debug({ socketId: socket.id, userId: user.id }, 'Socket connected');

      socket.on('orders.join', (payload: OrdersJoinPayload, ack?: SocketAck) => {
        void this.joinOrderRoom(socket, payload, ack);
      });

      socket.on('users.join', (payload: UsersJoinPayload, ack?: SocketAck) => {
        this.joinUserRoom(socket, payload, ack);
      });

      socket.on('orders.leave', (payload: OrdersJoinPayload, ack?: SocketAck) => {
        this.leaveOrderRoom(socket, payload, ack);
      });

      socket.on('users.leave', (payload: UsersJoinPayload, ack?: SocketAck) => {
        this.leaveUserRoom(socket, payload, ack);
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
    this.io.to(this.orderRoom(orderId)).emit(event, payload);
  }

  emitToUser(userId: number, event: string, payload: OrderRealtimePayload): void {
    if (!this.io) {
      return;
    }
    this.io.to(this.userRoom(userId)).emit(event, payload);
  }

  emitToMerchant(merchantId: number, event: string, payload: OrderRealtimePayload): void {
    if (!this.io) {
      return;
    }
    this.io.to(this.merchantRoom(merchantId)).emit(event, payload);
  }

  emitToCourier(courierId: number, event: string, payload: OrderRealtimePayload): void {
    if (!this.io) {
      return;
    }
    this.io.to(this.courierRoom(courierId)).emit(event, payload);
  }

  emitCourierOfferToCourier(
    courierId: number,
    event: string,
    payload: CourierOfferRealtimePayload,
  ): void {
    if (!this.io) {
      return;
    }
    this.io.to(this.courierRoom(courierId)).emit(event, payload);
  }

  emitToAdmins(event: string, payload: OrderRealtimePayload): void {
    if (!this.io) {
      return;
    }
    this.io.to(this.adminRoom()).emit(event, payload);
  }

  emitCourierLocationToOrder(orderId: string, payload: CourierLocationRealtimePayload): void {
    if (!this.io) {
      return;
    }
    this.io.to(this.orderRoom(orderId)).emit('courier.location.updated', payload);
  }

  private trackCourierPresence(socket: GatewaySocket, courierId: number): void {
    const refreshIntervalMs = Math.max(
      1_000,
      Math.floor((this.courierPresenceTtlSeconds * 1_000) / 3),
    );
    const refreshTimer = setInterval(() => {
      void this.courierPresence.refreshConnection(courierId, socket.id).catch((error: unknown) => {
        this.logger.warn({ error, courierId }, 'Failed to refresh courier presence');
      });
    }, refreshIntervalMs);
    refreshTimer.unref();

    void this.courierPresence.registerConnection(courierId, socket.id).catch((error: unknown) => {
      this.logger.warn({ error, courierId }, 'Failed to register courier presence');
    });

    socket.once('disconnect', () => {
      clearInterval(refreshTimer);
      void this.courierPresence.removeConnection(courierId, socket.id).catch((error: unknown) => {
        this.logger.warn({ error, courierId }, 'Failed to remove courier presence');
      });
    });
  }

  private async authenticateSocket(socket: GatewaySocket): Promise<AuthenticatedUser | undefined> {
    const token = this.extractToken(socket);
    if (!token) {
      return undefined;
    }

    const introspection = await this.authClient.introspect(token);
    return toSocketUser(introspection);
  }

  private extractToken(socket: GatewaySocket): string | undefined {
    const fromAuth = parseBearerToken(
      (socket.handshake.auth as { token?: unknown } | undefined)?.token,
    );
    if (fromAuth) {
      return fromAuth;
    }

    const authorization = socket.handshake.headers.authorization;
    const fromHeader = parseBearerToken(
      Array.isArray(authorization) ? authorization[0] : authorization,
    );
    if (fromHeader) {
      return fromHeader;
    }

    const tokenQuery = socket.handshake.query.token;
    const firstQuery = Array.isArray(tokenQuery) ? tokenQuery[0] : tokenQuery;
    return parseBearerToken(firstQuery);
  }

  private requireSocketUser(socket: GatewaySocket): AuthenticatedUser {
    const user = socket.data.user;
    if (!user) {
      throw new Error('Socket user missing');
    }
    return user;
  }

  private respond(ack: SocketAck | undefined, result: { ok: boolean; error?: string }): void {
    if (!ack) {
      return;
    }

    ack(result);
  }

  private parseOrderId(payload: OrdersJoinPayload | undefined): string | undefined {
    if (!payload || payload.orderId === undefined || payload.orderId === null) {
      return undefined;
    }

    const parsed = toOptionalPositiveInteger(payload.orderId);
    return parsed ? String(parsed) : undefined;
  }

  private parseUserId(payload: UsersJoinPayload | undefined, fallback: number): number | undefined {
    if (!payload || payload.userId === undefined || payload.userId === null) {
      return fallback;
    }

    return toOptionalPositiveInteger(payload.userId);
  }

  private async joinOrderRoom(
    socket: GatewaySocket,
    payload: OrdersJoinPayload,
    ack?: SocketAck,
  ): Promise<void> {
    const user = this.requireSocketUser(socket);
    if (!hasPermission(user, 'orders:read')) {
      this.respond(ack, { ok: false, error: 'Missing orders:read permission' });
      return;
    }

    const orderId = this.parseOrderId(payload);
    if (!orderId) {
      this.respond(ack, { ok: false, error: 'orderId is required' });
      return;
    }

    const canJoin = await this.canJoinOrderRoom(user, orderId);
    if (!canJoin) {
      this.respond(ack, { ok: false, error: 'Forbidden order room' });
      return;
    }

    await socket.join(this.orderRoom(orderId));
    this.respond(ack, { ok: true });
  }

  private joinUserRoom(socket: GatewaySocket, payload: UsersJoinPayload, ack?: SocketAck): void {
    const user = this.requireSocketUser(socket);
    const requestedUserId = this.parseUserId(payload, user.id);

    if (!requestedUserId) {
      this.respond(ack, { ok: false, error: 'userId is invalid' });
      return;
    }

    if (requestedUserId !== user.id) {
      this.respond(ack, { ok: false, error: 'Forbidden user room' });
      return;
    }

    void socket.join(this.userRoom(user.id));
    this.respond(ack, { ok: true });
  }

  private leaveOrderRoom(socket: GatewaySocket, payload: OrdersJoinPayload, ack?: SocketAck): void {
    const orderId = this.parseOrderId(payload);
    if (!orderId) {
      this.respond(ack, { ok: false, error: 'orderId is required' });
      return;
    }

    void socket.leave(this.orderRoom(orderId));
    this.respond(ack, { ok: true });
  }

  private leaveUserRoom(socket: GatewaySocket, payload: UsersJoinPayload, ack?: SocketAck): void {
    const user = this.requireSocketUser(socket);
    const requestedUserId = this.parseUserId(payload, user.id);

    if (!requestedUserId) {
      this.respond(ack, { ok: false, error: 'userId is invalid' });
      return;
    }

    if (requestedUserId !== user.id) {
      this.respond(ack, { ok: false, error: 'Forbidden user room' });
      return;
    }

    void socket.leave(this.userRoom(user.id));
    this.respond(ack, { ok: true });
  }

  private async canJoinOrderRoom(user: AuthenticatedUser, orderId: string): Promise<boolean> {
    const parsedOrderId = Number(orderId);
    if (!Number.isInteger(parsedOrderId) || parsedOrderId <= 0) {
      return false;
    }

    if (user.roles.includes('ADMIN')) {
      return true;
    }

    const order = await this.prisma.order.findUnique({
      where: { id: parsedOrderId },
      select: {
        customerId: true,
        merchantId: true,
        courierId: true,
      },
    });

    if (!order) {
      return false;
    }

    if (user.id === order.customerId) {
      return true;
    }

    if (user.merchantId && user.merchantId === order.merchantId) {
      return true;
    }

    if (user.courierId && order.courierId && user.courierId === order.courierId) {
      return true;
    }

    return false;
  }

  private orderRoom(orderId: string): string {
    return `room:order:${orderId}`;
  }

  private userRoom(userId: number): string {
    return `room:user:${String(userId)}`;
  }

  private merchantRoom(merchantId: number): string {
    return `room:merchant:${String(merchantId)}`;
  }

  private courierRoom(courierId: number): string {
    return `room:courier:${String(courierId)}`;
  }

  private adminRoom(): string {
    return 'room:admin';
  }
}
