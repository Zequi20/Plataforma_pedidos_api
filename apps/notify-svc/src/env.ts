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
    .refine(value => value.startsWith('postgres://') || value.startsWith('postgresql://'), {
      message: 'DATABASE_URL must be a postgres connection string'
    }),
  REDIS_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  SMTP_HOST: z.string().min(1).default('localhost'),
  SMTP_PORT: z.coerce.number().int().positive().default(2525),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  OUTBOX_DISPATCH_INTERVAL_MS: z.coerce.number().int().positive().default(5000)
});

export const env = envSchema.parse(process.env);
export const isProduction = env.NODE_ENV === 'production';
