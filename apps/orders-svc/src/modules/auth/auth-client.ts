import { setTimeout as setTimer } from 'node:timers/promises';

import type { Logger } from '@apipedidos/shared';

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

export class AuthClient {
  constructor(private readonly logger: Logger) {}

  async introspect(token: string): Promise<IntrospectResponse> {
    const controller = new AbortController();
    const timeout = setTimer(env.AUTH_SVC_TIMEOUT_MS).then(() => controller.abort()).catch(() => {});

    try {
      const response = await fetch(env.AUTH_SVC_INTROSPECT_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(env.AUTH_SVC_API_KEY
            ? {
                authorization: `Bearer ${env.AUTH_SVC_API_KEY}`
              }
            : {})
        },
        body: JSON.stringify({ token }),
        signal: controller.signal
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
      controller.abort();
      await timeout;
    }
  }
}
