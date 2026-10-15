import { config } from 'dotenv-safe';
import { z } from 'zod';

config({
  allowEmptyValues: false,
  example: '.env.example',
});

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.string().min(1).default('products-svc'),
  PORT: z.coerce.number().int().positive().default(3004),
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
  DIRECT_URL: z.string().optional(),
  REDIS_URL: z.string().min(1),
  AUTH_SVC_INTROSPECT_URL: z.string().url(),
  AUTH_SVC_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  AUTH_SVC_API_KEY: z.string().optional(),
  SOCKET_PATH: z.string().min(1).default('/ws'),
  SOCKET_CORS_ORIGIN: z.string().optional(),
});

export const env = envSchema.parse(process.env);
export const isProduction = env.NODE_ENV === 'production';
