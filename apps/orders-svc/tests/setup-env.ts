import { randomUUID } from 'node:crypto';

import { vi } from 'vitest';

process.env.NODE_ENV ??= 'test';
process.env.SERVICE_NAME ??= 'orders-svc';
process.env.PORT ??= '3002';
process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/orders_svc_test';
process.env.DIRECT_URL ??= process.env.DATABASE_URL;
process.env.REDIS_URL ??= 'redis://localhost:6379/1';
process.env.AUTH_SVC_INTROSPECT_URL ??= 'http://auth-svc.test/api/v1/introspect';
process.env.AUTH_SVC_TIMEOUT_MS ??= '500';
process.env.AUTH_SVC_API_KEY ??= 'test-key';
process.env.PRODUCTS_SVC_BASE_URL ??= 'http://products-svc.test/api/v1';
process.env.PRODUCTS_SVC_TIMEOUT_MS ??= '500';
process.env.OUTBOX_DISPATCH_INTERVAL_MS ??= '1000';
process.env.AUTO_ASSIGNMENT_CONFIRMATION_DELAY_MS ??= '100';
process.env.AUTO_ASSIGNMENT_DELAY_MS ??= '100';
process.env.COURIER_OFFER_TIMEOUT_MS ??= '200';
process.env.COURIER_OFFER_ROUND_DELAY_MS ??= '20';
process.env.COURIER_OFFER_NO_COURIER_RETRY_MS ??= '20';
process.env.AUTO_ASSIGNMENT_WORKER_INTERVAL_MS ??= '10';
process.env.AUTO_ASSIGNMENT_RETRY_INITIAL_DELAY_MS ??= '20';
process.env.AUTO_ASSIGNMENT_RETRY_MAX_DELAY_MS ??= '100';
process.env.AUTO_ASSIGNMENT_LOCK_TIMEOUT_MS ??= '100';
process.env.AUTO_ASSIGNMENT_RECONCILE_INTERVAL_MS ??= '50';
process.env.COURIER_LOCATION_TTL_SECONDS ??= '120';
process.env.COURIER_PRESENCE_TTL_SECONDS ??= '90';
process.env.CUSTOM_DELIVERY_BASE_COST ??= '5000';
process.env.CUSTOM_DELIVERY_COST_PER_KM ??= '2500';
process.env.SOCKET_PATH ??= '/ws-tests';
process.env.SOCKET_CORS_ORIGIN ??= 'http://client.test';

const defaultResponses = new Map<string, unknown>([
  [
    'customer-token',
    {
      active: true,
      sub: 201,
      roles: ['CUSTOMER'],
      perms: ['orders:create', 'orders:read', 'orders:update-items', 'products:read'],
    },
  ],
  [
    'merchant-token',
    {
      active: true,
      sub: 301,
      roles: ['MERCHANT'],
      perms: [
        'orders:read',
        'orders:assign',
        'orders:update-items',
        'orders:update-estimate',
        'orders:update-status',
        'orders:manage',
        'products:read',
      ],
      merchantId: 101,
    },
  ],
  [
    'other-merchant-token',
    {
      active: true,
      sub: 302,
      roles: ['MERCHANT'],
      perms: ['orders:read', 'orders:update-estimate', 'orders:update-status'],
      merchantId: 102,
    },
  ],
  [
    'other-customer-token',
    {
      active: true,
      sub: 202,
      roles: ['CUSTOMER'],
      perms: ['orders:create', 'orders:read', 'orders:update-items', 'products:read'],
    },
  ],
  [
    'courier-token',
    {
      active: true,
      sub: 401,
      roles: ['COURIER'],
      perms: [
        'orders:read',
        'orders:update-estimate',
        'orders:update-status',
        'orders:respond-offer',
      ],
      courierId: 501,
    },
  ],
  [
    'other-courier-token',
    {
      active: true,
      sub: 402,
      roles: ['COURIER'],
      perms: ['orders:read', 'orders:update-estimate', 'orders:update-status'],
      courierId: 502,
    },
  ],
  [
    'admin-token',
    {
      active: true,
      sub: 1,
      roles: ['ADMIN'],
      perms: [
        'orders:manage',
        'orders:read',
        'orders:update-items',
        'orders:update-estimate',
        'orders:update-status',
        'orders:assign',
      ],
    },
  ],
]);

// Fictitious merchants: 101/102 open without fee, 103 closed, 104 open with a G. 10.000 fee.
// Tests may replace entries through globalThis.__ordersTestCatalog to simulate catalog changes.
const merchantReferences = new Map<number, Record<string, unknown>>([
  [101, { isOpen: true, deliveryCost: 0, autoConfirmOrders: true }],
  [102, { isOpen: true, deliveryCost: 0, autoConfirmOrders: false }],
  [103, { isOpen: false, deliveryCost: 7000, autoConfirmOrders: true }],
  [104, { isOpen: true, deliveryCost: 10000, autoConfirmOrders: false }],
]);

const catalogProducts = new Map<number, unknown>([
  [
    1001,
    {
      id: 1001,
      merchantId: 101,
      sku: 'SKU-TEST-1001',
      name: 'Test Item',
      price: 19.95,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'AVAILABLE',
    },
  ],
  [
    1002,
    {
      id: 1002,
      merchantId: 101,
      sku: 'SKU-TEST-1002',
      name: 'Combo Item',
      price: 10,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'AVAILABLE',
    },
  ],
  [
    1003,
    {
      id: 1003,
      merchantId: 101,
      sku: 'SKU-TEST-1003',
      name: 'Out of stock item',
      price: 15,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'OUT_OF_STOCK',
    },
  ],
  [
    1004,
    {
      id: 1004,
      merchantId: 101,
      type: 'SERVICE',
      sku: 'SERVICE-DELIVERY-1004',
      name: 'Delivery service',
      price: 25,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'AVAILABLE',
      metadata: { serviceMode: 'DELIVERY' },
    },
  ],
  [
    1005,
    {
      id: 1005,
      merchantId: 101,
      type: 'SERVICE',
      sku: 'SERVICE-PICKUP-1005',
      name: 'In-store service',
      price: 30,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'AVAILABLE',
      metadata: { serviceMode: 'PICKUP' },
    },
  ],
  [
    1006,
    {
      id: 1006,
      merchantId: 101,
      type: 'PRODUCT',
      sku: 'PRODUCT-PICKUP-1006',
      name: 'Pickup-only product',
      price: 12,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'AVAILABLE',
      metadata: { serviceMode: 'PICKUP' },
    },
  ],
  [
    1007,
    {
      id: 1007,
      merchantId: 102,
      type: 'PRODUCT',
      sku: 'SKU-MANUAL-1007',
      name: 'Slow preparation item',
      price: 42,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'AVAILABLE',
    },
  ],
  [
    1008,
    {
      id: 1008,
      merchantId: 103,
      type: 'PRODUCT',
      sku: 'SKU-CLOSED-1008',
      name: 'Closed merchant item',
      price: 20000,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'AVAILABLE',
    },
  ],
  [
    1009,
    {
      id: 1009,
      merchantId: 104,
      type: 'PRODUCT',
      sku: 'SKU-FEE-1009',
      name: 'Fee merchant item',
      price: 20000,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'AVAILABLE',
    },
  ],
  [
    1010,
    {
      id: 1010,
      merchantId: 104,
      type: 'PRODUCT',
      sku: 'SKU-USD-1010',
      name: 'USD item',
      price: 15,
      currency: 'USD',
      available: true,
      availabilityStatus: 'AVAILABLE',
    },
  ],
  [
    1011,
    {
      id: 1011,
      merchantId: 104,
      type: 'PRODUCT',
      sku: 'SKU-UNIT-1011',
      name: 'Unit price item',
      price: 5000,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'AVAILABLE',
    },
  ],
  [
    1012,
    {
      id: 1012,
      merchantId: 101,
      type: 'SERVICE',
      sku: 'SERVICE-LOCAL-1012',
      name: 'Legacy local service',
      price: 40,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'AVAILABLE',
      metadata: { serviceMode: 'local', durationMinutes: 45, requiresAppointment: true },
    },
  ],
  [
    1013,
    {
      id: 1013,
      merchantId: 101,
      type: 'PRODUCT',
      sku: 'PRODUCT-UNKNOWN-1013',
      name: 'Unknown mode product',
      price: 11,
      currency: 'PYG',
      available: true,
      availabilityStatus: 'AVAILABLE',
      metadata: { serviceMode: 'anywhere' },
    },
  ],
]);

(globalThis as Record<string, unknown>).__ordersTestCatalog = catalogProducts;
(globalThis as Record<string, unknown>).__ordersTestMerchants = merchantReferences;

type FetchInput = string | URL | Request;

const toUrlString = (input: FetchInput): string => {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
};

vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
  const url = toUrlString(input);
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');

  if (method === 'POST' && url.includes('/introspect')) {
    const token = (() => {
      if (!init?.body) return undefined;
      try {
        const parsed = JSON.parse(init.body.toString()) as { token?: string };
        return parsed.token;
      } catch (error) {
        return undefined;
      }
    })();

    const response = token ? defaultResponses.get(token) : undefined;

    if (!response) {
      return new Response(JSON.stringify({ active: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response(JSON.stringify(response), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  if (method === 'POST' && url.includes('/internal/lookup')) {
    const body = (() => {
      if (!init?.body) return {};
      try {
        return JSON.parse(init.body.toString()) as {
          userIds?: number[];
          merchantIds?: number[];
          courierIds?: number[];
          allCouriers?: boolean;
          favoriteForMerchantId?: number;
        };
      } catch (error) {
        return {};
      }
    })();
    // Merchant 105 simulates an auth-svc failure: a failed lookup must never mean "open".
    if (body.merchantIds?.includes(105)) {
      return new Response(JSON.stringify({ title: 'lookup failed' }), { status: 500 });
    }
    const courierUserIds = new Map<number, number>([
      [501, 401],
      [502, 402],
    ]);

    return new Response(
      JSON.stringify({
        users: (body.userIds ?? []).map(id => ({ id })),
        merchants: (body.merchantIds ?? []).flatMap(id => {
          const merchant = merchantReferences.get(id);
          return merchant ? [{ id, userId: id + 200, ...merchant }] : [];
        }),
        couriers: (body.allCouriers
          ? Array.from(courierUserIds.keys())
          : (body.courierIds ?? [])
        ).flatMap(id => {
          const userId = courierUserIds.get(id);
          return userId
            ? [
                {
                  id,
                  available: true,
                  isOnline: true,
                  user: { id: userId },
                  ...(body.favoriteForMerchantId
                    ? { isFavorite: body.favoriteForMerchantId === 101 }
                    : {}),
                },
              ]
            : [];
        }),
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  }

  if (method === 'GET' && url.includes('/products/')) {
    const id = Number(url.split('/products/')[1]?.split('?')[0]);
    const product = Number.isFinite(id) ? catalogProducts.get(id) : undefined;

    if (!product) {
      return new Response(JSON.stringify({ title: 'Product not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response(JSON.stringify(product), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ active: false }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
});

export const makeCustomerToken = () => 'customer-token';
export const makeOtherCustomerToken = () => 'other-customer-token';
export const makeMerchantToken = () => 'merchant-token';
export const makeOtherMerchantToken = () => 'other-merchant-token';
export const makeCourierToken = () => 'courier-token';
export const makeOtherCourierToken = () => 'other-courier-token';
export const makeAdminToken = () => 'admin-token';
export const makeIdempotencyKey = () => randomUUID();
