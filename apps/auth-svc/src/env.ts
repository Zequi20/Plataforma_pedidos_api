import { config } from 'dotenv-safe';
import { z } from 'zod';

config({
  allowEmptyValues: false,
  example: '.env.example'
});

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.string().min(1).default('auth-svc'),
  PORT: z.coerce.number().int().positive().default(3001),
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
        message: 'DATABASE_URL must be a valid postgres connection string or file path'
      }
    ),
  REDIS_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ISSUER: z.string().min(1).default('apipedidos'),
  JWT_AUDIENCE: z.string().min(1).default('apipedidos.clients'),
  ACCESS_TOKEN_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  OUTBOX_DISPATCH_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  OUTBOX_MAX_RETRIES: z.coerce.number().int().positive().default(8),
  OUTBOX_PROCESSING_TIMEOUT_MS: z.coerce.number().int().positive().default(60000),
  // Published events are deleted from the outbox and from AUTH_STREAM after this long. The privacy
  // policy promises at most 7 days (legal-pages.ts); at least 1 hour so slow consumers catch up.
  OUTBOX_RETENTION_MS: z.coerce.number().int().min(3600000).max(604800000).default(604800000),
  // Stream read by orders-svc and notify-svc (`auth.user.deleted`, password reset codes).
  AUTH_STREAM: z.string().min(1).default('auth.events'),
  AUTH_SVC_API_KEY: z.string().min(1).optional(),
  // Comma-separated OAuth client IDs accepted as Google ID token audience (Android Web + iOS).
  GOOGLE_CLIENT_IDS: z
    .string()
    .optional()
    .transform(value =>
      (value ?? '')
        .split(',')
        .map(id => id.trim())
        .filter(Boolean)
    ),
  // Public legal pages (/legal/privacidad, /legal/eliminar-cuenta) required by Google Play.
  // They answer 503 until the three values are set, so a policy never goes out unsigned.
  LEGAL_BRAND_NAME: z.string().trim().min(1).optional(),
  LEGAL_ENTITY_NAME: z.string().trim().min(1).optional(),
  LEGAL_CONTACT_EMAIL: z.string().trim().email().optional()
});

export const env = envSchema.parse(process.env);

export const isProduction = env.NODE_ENV === 'production';
