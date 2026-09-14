import type { Logger } from 'pino';

import { env } from '../../env';

interface IntrospectSuccess {
  active: true;
  sub: number;
  roles?: string[];
  role?: string;
  perms?: string[];
  email?: string;
  merchantId?: number | null;
  courierId?: number | null;
}

interface IntrospectFailure {
  active: false;
}

export type IntrospectResponse = IntrospectSuccess | IntrospectFailure;

export interface MerchantReference {
  id: number;
  userId?: number;
}

export interface CourierReference {
  id: number;
  user?: { id: number };
}

export interface LookupResponse {
  users: Array<{ id: number }>;
  merchants: MerchantReference[];
  couriers: CourierReference[];
}

export class AuthClient {
  constructor(private readonly logger: Logger) {}

  private buildLookupUrl(): string {
    const baseUrl = new URL(env.AUTH_SVC_INTROSPECT_URL);
    const basePath = baseUrl.pathname.endsWith('/introspect')
      ? baseUrl.pathname.replace(/\/introspect$/, '')
      : baseUrl.pathname.replace(/\/$/, '');
    baseUrl.pathname = basePath;
    return `${baseUrl.toString().replace(/\/$/, '')}/internal/lookup`;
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

      const payload = (await response.json()) as IntrospectResponse;
      return payload;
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
    merchantIds?: number[];
    courierIds?: number[];
  }): Promise<LookupResponse> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), env.AUTH_SVC_TIMEOUT_MS);

    try {
      const response = await fetch(this.buildLookupUrl(), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(env.AUTH_SVC_API_KEY ? { authorization: `Bearer ${env.AUTH_SVC_API_KEY}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Auth lookup failed with status ${response.status}`);
      }

      return (await response.json()) as LookupResponse;
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
