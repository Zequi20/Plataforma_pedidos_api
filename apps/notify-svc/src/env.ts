import { config } from 'dotenv-safe';
import { z } from 'zod';

config({
  allowEmptyValues: false,
  example: '.env.example',
});

const envSchema = z
  .object({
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
          message: 'DATABASE_URL must be a postgres connection string or file path',
        },
      ),
    REDIS_URL: z.string().min(1),
    AUTH_SVC_INTROSPECT_URL: z.string().url(),
    AUTH_SVC_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
    AUTH_SVC_API_KEY: z.string().optional(),
    PUSH_PROVIDER: z.enum(['firebase', 'noop']).default('noop'),
    FCM_PROJECT_ID: z.string().min(1).optional(),
    FCM_CLIENT_EMAIL: z.string().min(1).optional(),
    FCM_PRIVATE_KEY: z.string().min(1).optional(),
    OUTBOX_DISPATCH_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
    ORDERS_STREAM: z.string().min(1).default('orders.events'),
    AUTH_STREAM: z.string().min(1).default('auth.events'),
    PUSH_QUEUE_NAME: z.string().min(1).default('push-send'),
    STREAM_PENDING_CLAIM_INTERVAL_MS: z.coerce.number().int().positive().default(15000),
    STREAM_PENDING_MIN_IDLE_MS: z.coerce.number().int().positive().default(30000),
    STREAM_MAX_PROCESSING_ATTEMPTS: z.coerce.number().int().positive().default(5),
    STREAM_DEAD_LETTER_SUFFIX: z.string().min(1).default('.dead-letter'),
    SOCKET_PATH: z.string().min(1).default('/ws'),
    SOCKET_CORS_ORIGIN: z.string().optional(),
    EMAIL_PROVIDER: z.enum(['smtp', 'resend', 'brevo', 'noop']).default('noop'),
    // e.g. smtps://user:password@smtp.example.com:465
    SMTP_URL: z.string().min(1).optional(),
    // Resend and Brevo send over HTTPS, so they work where outbound SMTP is blocked (Railway Hobby).
    RESEND_API_KEY: z.string().min(1).optional(),
    BREVO_API_KEY: z.string().min(1).optional(),
    // e.g. "El Ponce <no-reply@example.com>"
    EMAIL_FROM: z.string().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.EMAIL_PROVIDER === 'smtp') {
      if (!value.SMTP_URL || !/^smtps?:\/\//.test(value.SMTP_URL)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SMTP_URL'],
          message: 'SMTP_URL must be an smtp:// or smtps:// URL when EMAIL_PROVIDER=smtp',
        });
      }
    }

    if (value.EMAIL_PROVIDER === 'resend' && !value.RESEND_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['RESEND_API_KEY'],
        message: 'RESEND_API_KEY is required when EMAIL_PROVIDER=resend',
      });
    }

    if (value.EMAIL_PROVIDER === 'brevo' && !value.BREVO_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['BREVO_API_KEY'],
        message: 'BREVO_API_KEY is required when EMAIL_PROVIDER=brevo',
      });
    }

    if (value.EMAIL_PROVIDER !== 'noop' && !value.EMAIL_FROM) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EMAIL_FROM'],
        message: `EMAIL_FROM is required when EMAIL_PROVIDER=${value.EMAIL_PROVIDER}`,
      });
    }

    if (value.PUSH_PROVIDER !== 'firebase') {
      return;
    }

    if (!value.FCM_PROJECT_ID) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['FCM_PROJECT_ID'],
        message: 'FCM_PROJECT_ID is required when PUSH_PROVIDER=firebase',
      });
    }

    if (!value.FCM_CLIENT_EMAIL || !z.string().email().safeParse(value.FCM_CLIENT_EMAIL).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['FCM_CLIENT_EMAIL'],
        message: 'FCM_CLIENT_EMAIL must be a valid email when PUSH_PROVIDER=firebase',
      });
    }

    const privateKey = value.FCM_PRIVATE_KEY?.replace(/\\n/g, '\n');
    if (
      !privateKey ||
      !privateKey.includes('-----BEGIN PRIVATE KEY-----') ||
      !privateKey.includes('-----END PRIVATE KEY-----')
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['FCM_PRIVATE_KEY'],
        message: 'FCM_PRIVATE_KEY must be a valid PEM private key when PUSH_PROVIDER=firebase',
      });
    }
  });

export const env = envSchema.parse(process.env);
export const isProduction = env.NODE_ENV === 'production';
