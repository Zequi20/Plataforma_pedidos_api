import { config } from 'dotenv-safe';
import { z } from 'zod';

config({
  allowEmptyValues: false,
  example: '.env.example'
});

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.string().min(1).default('notify-svc'),
  PORT: z.coerce.number().int().positive().default(3003),
  DATABASE_URL: z
    .string()
    .min(1)
    .refine(
      value =>
        value.startsWith('postgres://') ||
        value.startsWith('postgresql://') ||
        value.startsWith('file:'),
      {
        message: 'DATABASE_URL must be a postgres connection string or file path'
      }
    ),
  REDIS_URL: z.string().min(1),
  AUTH_SVC_INTROSPECT_URL: z.string().url(),
  AUTH_SVC_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  AUTH_SVC_API_KEY: z.string().optional(),
  FCM_PROJECT_ID: z.string().min(1),
  FCM_CLIENT_EMAIL: z.string().email(),
  FCM_PRIVATE_KEY: z.string().min(1),
  OUTBOX_DISPATCH_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  ORDERS_STREAM: z.string().min(1).default('orders.events'),
  AUTH_STREAM: z.string().min(1).default('auth.events'),
  PUSH_QUEUE_NAME: z.string().min(1).default('push-send'),
  SOCKET_PATH: z.string().min(1).default('/ws'),
  SOCKET_CORS_ORIGIN: z.string().optional()
});

export const env = envSchema.parse(process.env);
export const isProduction = env.NODE_ENV === 'production';
