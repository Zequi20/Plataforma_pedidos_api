import { config } from 'dotenv-safe';
import { z } from 'zod';

config({
  allowEmptyValues: false,
  example: '.env.example',
});

const isValidTimeZone = (value: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.string().min(1).default('orders-svc'),
  PORT: z.coerce.number().int().positive().default(3002),
  // Proxy hops in front of the service (Render/Railway = 1); rate limits need the client IP.
  TRUST_PROXY_HOPS: z.coerce.number().int().nonnegative().optional(),
  DATABASE_URL: z
    .string()
    .min(1)
    .refine(
      value =>
        value.startsWith('postgres://') ||
        value.startsWith('postgresql://') ||
        value.startsWith('file:'),
      {
        message: 'DATABASE_URL must be a valid postgres connection string or file path',
      },
    ),
  REDIS_URL: z.string().min(1),
  AUTH_SVC_INTROSPECT_URL: z.string().url(),
  AUTH_SVC_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  AUTH_SVC_API_KEY: z.string().optional(),
  PRODUCTS_SVC_BASE_URL: z.string().url(),
  PRODUCTS_SVC_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  OUTBOX_DISPATCH_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  OUTBOX_MAX_RETRIES: z.coerce.number().int().positive().default(8),
  OUTBOX_PROCESSING_TIMEOUT_MS: z.coerce.number().int().positive().default(60000),
  // Published events are deleted from the outbox and from orders.events after this long. The
  // privacy policy promises at most 7 days (auth-svc legal-pages.ts); at least 1 hour so slow
  // consumers catch up.
  OUTBOX_RETENTION_MS: z.coerce.number().int().min(3600000).max(604800000).default(604800000),
  AUTO_ASSIGNMENT_CONFIRMATION_DELAY_MS: z.coerce.number().int().positive().default(1000),
  AUTO_ASSIGNMENT_DELAY_MS: z.coerce.number().int().positive().default(2000),
  COURIER_OFFER_TIMEOUT_MS: z.coerce.number().int().positive().default(20000),
  COURIER_OFFER_ROUND_DELAY_MS: z.coerce.number().int().positive().default(5000),
  COURIER_OFFER_NO_COURIER_RETRY_MS: z.coerce.number().int().positive().default(10000),
  AUTO_ASSIGNMENT_WORKER_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
  AUTO_ASSIGNMENT_RETRY_INITIAL_DELAY_MS: z.coerce.number().int().positive().default(5000),
  AUTO_ASSIGNMENT_RETRY_MAX_DELAY_MS: z.coerce.number().int().positive().default(60000),
  AUTO_ASSIGNMENT_LOCK_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  AUTO_ASSIGNMENT_RECONCILE_INTERVAL_MS: z.coerce.number().int().positive().default(30000),
  COURIER_LOCATION_TTL_SECONDS: z.coerce.number().int().positive().default(120),
  COURIER_PRESENCE_TTL_SECONDS: z.coerce.number().int().positive().default(90),
  CUSTOM_DELIVERY_BASE_COST: z.coerce.number().nonnegative().default(5000),
  CUSTOM_DELIVERY_COST_PER_KM: z.coerce.number().nonnegative().default(2500),
  // When true, catalog creation and item additions must carry the amounts the customer accepted.
  // Off by default so app versions that do not send them keep working during the rollout.
  ORDERS_REQUIRE_ACCEPTED_AMOUNTS: z
    .enum(['true', 'false'])
    .default('false')
    .transform(value => value === 'true'),
  // Civil day used for courier daily figures; resolved through the IANA time zone database.
  BUSINESS_TIME_ZONE: z
    .string()
    .min(1)
    .refine(isValidTimeZone, { message: 'BUSINESS_TIME_ZONE must be an IANA time zone' })
    .default('America/Asuncion'),
  SOCKET_PATH: z.string().min(1).default('/ws'),
  SOCKET_CORS_ORIGIN: z.string().optional(),
  // Stream where auth-svc publishes `auth.user.deleted`.
  AUTH_STREAM: z.string().min(1).default('auth.events'),
  CUSTOMER_ERASURE_SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(600000),
  // Logistics distribution module (carrier sheets, delivery routes, collections). Off by default:
  // its routes are not registered and its workers do not run until it is enabled.
  LOGISTICS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform(value => value === 'true'),
  // Days after a route closes before recipient names, phones, addresses and coordinates are erased.
  LOGISTICS_PII_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  LOGISTICS_PII_SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(3600000),
});

export const env = envSchema.parse(process.env);
export const isProduction = env.NODE_ENV === 'production';
