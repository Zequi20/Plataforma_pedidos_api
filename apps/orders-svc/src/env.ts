import { config } from 'dotenv-safe';
import { z } from 'zod';

config({
  allowEmptyValues: false,
  example: '.env.example'
});

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.string().min(1).default('orders-svc'),
  PORT: z.coerce.number().int().positive().default(3002),
  DATABASE_URL: z
    .string()
    .min(1)
    .refine(value => value.startsWith('postgres://') || value.startsWith('postgresql://'), {
      message: 'DATABASE_URL must be a valid postgres connection string'
    }),
  REDIS_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  OUTBOX_DISPATCH_INTERVAL_MS: z.coerce.number().int().positive().default(5000)
});

export const env = envSchema.parse(process.env);
export const isProduction = env.NODE_ENV === 'production';
