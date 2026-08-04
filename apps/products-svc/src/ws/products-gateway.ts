import type { Server as HttpServer } from 'node:http';

import type { ProductAvailabilityStatus } from '#prisma/client';
import { hasPermission, type AuthenticatedUser, type Logger } from '@apipedidos/shared';
import { Server, type Socket } from 'socket.io';

import { env } from '../env';
import { authenticatedUserFromIntrospection } from '../middleware/authenticate';
import type { AuthClient } from '../modules/auth/auth-client';

export interface CatalogUpdatedPayload {
  action: 'CREATED' | 'UPDATED' | 'DELETED' | 'IMPORTED';
  merchantId: number;
  productId?: number;
  available?: boolean;
  availabilityStatus?: ProductAvailabilityStatus;
  updatedAt: string;
}

type EmptyEvents = Record<string, never>;
type GatewaySocket = Socket<EmptyEvents, EmptyEvents, EmptyEvents, GatewaySocketData>;

interface GatewaySocketData {
  user?: AuthenticatedUser;
}

const parseBearerToken = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const [scheme, token, ...rest] = trimmed.split(/\s+/);
  if (rest.length > 0) return undefined;
  if (!token) return scheme;
  return scheme.toLowerCase() === 'bearer' ? token : undefined;
};

export class ProductsGateway {
  private io: Server<EmptyEvents, EmptyEvents, EmptyEvents, GatewaySocketData> | undefined;

  constructor(
    private readonly logger: Logger,
    private readonly authClient: AuthClient,
  ) {}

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
          if (!user || !hasPermission(user, 'products:read')) {
            next(new Error('Unauthorized'));
            return;
          }
          socket.data.user = user;
          next();
        })
        .catch((error: unknown) => {
          this.logger.warn({ error }, 'Products socket authentication failed');
          next(new Error('Unauthorized'));
        });
    });

    this.io.on('connection', socket => {
      const user = socket.data.user;
      if (!user) {
        socket.disconnect(true);
        return;
      }

      void socket.join(this.catalogRoom());
      this.logger.debug({ socketId: socket.id, userId: user.id }, 'Products socket connected');

      socket.on('disconnect', reason => {
        this.logger.debug({ socketId: socket.id, reason }, 'Products socket disconnected');
      });
    });
  }

  emitCatalogUpdated(payload: CatalogUpdatedPayload): void {
    this.io?.to(this.catalogRoom()).emit('catalog.updated', payload);
  }

  private async authenticateSocket(socket: GatewaySocket): Promise<AuthenticatedUser | undefined> {
    const token = this.extractToken(socket);
    if (!token) return undefined;
    return authenticatedUserFromIntrospection(await this.authClient.introspect(token));
  }

  private extractToken(socket: GatewaySocket): string | undefined {
    const fromAuth = parseBearerToken(
      (socket.handshake.auth as { token?: unknown } | undefined)?.token,
    );
    if (fromAuth) return fromAuth;

    const authorization = socket.handshake.headers.authorization;
    const fromHeader = parseBearerToken(
      Array.isArray(authorization) ? authorization[0] : authorization,
    );
    if (fromHeader) return fromHeader;

    const queryToken = socket.handshake.query.token;
    return parseBearerToken(Array.isArray(queryToken) ? queryToken[0] : queryToken);
  }

  private catalogRoom(): string {
    return 'room:catalog:all';
  }
}
