import { vi } from 'vitest';

process.env.NODE_ENV ??= 'test';
process.env.SERVICE_NAME ??= 'notify-svc';
process.env.PORT ??= '3003';
process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/notify_svc_test';
process.env.DIRECT_URL ??= process.env.DATABASE_URL;
process.env.REDIS_URL ??= 'redis://localhost:6379/2';
process.env.AUTH_SVC_INTROSPECT_URL ??= 'http://auth-svc.test/api/v1/introspect';
process.env.AUTH_SVC_TIMEOUT_MS ??= '200';
process.env.AUTH_SVC_API_KEY ??= 'test-service-key';
process.env.PUSH_PROVIDER ??= 'noop';
process.env.FCM_PROJECT_ID ??= 'demo-project';
process.env.FCM_CLIENT_EMAIL ??= 'demo@demo.test';
process.env.FCM_PRIVATE_KEY ??= '-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----\n';
process.env.OUTBOX_DISPATCH_INTERVAL_MS ??= '1000';
process.env.ORDERS_STREAM ??= 'orders.events';
process.env.AUTH_STREAM ??= 'auth.events';
process.env.PUSH_QUEUE_NAME ??= 'push-send';
process.env.SOCKET_PATH ??= '/ws-tests';
process.env.SOCKET_CORS_ORIGIN ??= 'http://localhost.test';

const introspectionResponses = new Map<string, unknown>([
  [
    'customer-token',
    {
      active: true,
      sub: 201,
      roles: ['CUSTOMER'],
      perms: ['notifications:send', 'notifications:read'],
    },
  ],
  [
    'admin-token',
    {
      active: true,
      sub: 1,
      roles: ['ADMIN'],
      perms: ['notifications:send'],
    },
  ],
  [
    'other-customer-token',
    {
      active: true,
      sub: 202,
      roles: ['CUSTOMER'],
      perms: ['notifications:read'],
    },
  ],
  [
    'courier-token',
    {
      active: true,
      sub: 301,
      roles: ['COURIER'],
      perms: ['notifications:read'],
      courierId: 401,
    },
  ],
]);

vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
  if (!init?.body) {
    return new Response(JSON.stringify({ active: false }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  const token = JSON.parse(init.body.toString()).token as string | undefined;
  const payload = token ? introspectionResponses.get(token) : undefined;

  return new Response(JSON.stringify(payload ?? { active: false }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
});

vi.mock('firebase-admin', () => {
  const sendEachForMulticast = vi.fn(async () => ({
    successCount: 1,
    failureCount: 0,
    responses: [
      {
        success: true,
      },
    ],
  }));

  return {
    default: {
      initializeApp: vi.fn(() => ({
        messaging: () => ({
          sendEachForMulticast,
        }),
      })),
    },
    initializeApp: vi.fn(() => ({
      messaging: () => ({
        sendEachForMulticast,
      }),
    })),
    credential: {
      cert: vi.fn(() => ({})),
    },
  };
});

export const makeCustomerToken = () => 'customer-token';
export const makeOtherCustomerToken = () => 'other-customer-token';
export const makeAdminToken = () => 'admin-token';
export const makeCourierToken = () => 'courier-token';
