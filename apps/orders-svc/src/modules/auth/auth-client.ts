import type { Logger } from '@apipedidos/shared';
import { HttpError } from '@apipedidos/shared';

import { env } from '../../env';

interface IntrospectSuccess {
  active: true;
  sub: number;
  roles?: string[];
  role?: string;
  perms?: string[];
  exp?: number;
  email?: string;
  merchantId?: number | null;
  courierId?: number | null;
}

interface IntrospectFailure {
  active: false;
}

export type IntrospectResponse = IntrospectSuccess | IntrospectFailure;

export interface EntityReference {
  id: number;
  email?: string;
  nickname?: string;
  name?: string;
  phone?: string;
  contactEmail?: string | null;
  deliveryCost?: number;
  isOpen?: boolean;
  autoConfirmOrders?: boolean;
  metadata?: Record<string, unknown> | null;
}

export interface MerchantReference {
  id: number;
  userId?: number;
  name?: string;
  contactEmail?: string | null;
  deliveryCost?: number;
  isOpen?: boolean;
  autoConfirmOrders?: boolean;
  metadata?: Record<string, unknown> | null;
}

export interface CourierReference {
  id: number;
  name?: string;
  user?: EntityReference;
  available?: boolean;
  isOnline?: boolean;
  isFavorite?: boolean;
}

interface LookupResponse {
  users: EntityReference[];
  merchants: MerchantReference[];
  couriers: CourierReference[];
}

export class AuthClient {
  constructor(private readonly logger: Logger) {}

  private buildUrl(path: string): string {
    const baseUrl = new URL(env.AUTH_SVC_INTROSPECT_URL);
    const basePath = baseUrl.pathname.endsWith('/introspect')
      ? baseUrl.pathname.replace(/\/introspect$/, '')
      : baseUrl.pathname.replace(/\/$/, '');
    baseUrl.pathname = basePath;
    const normalizedBase = baseUrl.toString().replace(/\/$/, '');
    return `${normalizedBase}${path}`;
  }

  async introspect(token: string): Promise<IntrospectResponse> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), env.AUTH_SVC_TIMEOUT_MS);

    try {
      const response = await fetch(env.AUTH_SVC_INTROSPECT_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(env.AUTH_SVC_API_KEY
            ? {
                authorization: `Bearer ${env.AUTH_SVC_API_KEY}`,
              }
            : {}),
        },
        body: JSON.stringify({ token }),
        signal: controller.signal,
      });

      if (!response.ok) {
        this.logger.warn({ status: response.status }, 'Auth introspection failed');
        return { active: false };
      }

      const data = (await response.json()) as IntrospectResponse;
      return data;
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        this.logger.error('Auth introspection timed out');
      } else {
        this.logger.error({ error }, 'Auth introspection error');
      }

      return { active: false };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async lookupReferences(payload: {
    userIds?: number[];
    merchantIds?: number[];
    courierIds?: number[];
    allCouriers?: boolean;
    operationalCouriersOnly?: boolean;
    favoriteForMerchantId?: number;
  }): Promise<LookupResponse> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), env.AUTH_SVC_TIMEOUT_MS);

    try {
      const response = await fetch(this.buildUrl('/internal/lookup'), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(env.AUTH_SVC_API_KEY
            ? {
                authorization: `Bearer ${env.AUTH_SVC_API_KEY}`,
              }
            : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        this.logger.error({ status: response.status }, 'Auth service lookup failed');
        throw new HttpError(502, {
          title: 'Auth service unavailable',
          detail: 'Failed to resolve related entities',
        });
      }

      return (await response.json()) as LookupResponse;
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        this.logger.error('Auth service lookup timed out');
        throw new HttpError(503, {
          title: 'Auth service unavailable',
          detail: 'Auth service lookup timed out',
        });
      }

      if (error instanceof HttpError) {
        throw error;
      }

      this.logger.error({ error }, 'Auth service lookup error');
      throw new HttpError(503, {
        title: 'Auth service unavailable',
        detail: 'Auth service lookup request failed',
      });
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
