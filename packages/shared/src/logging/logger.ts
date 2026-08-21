import pino, { type Logger, type LoggerOptions } from 'pino';

export type { Logger } from 'pino';

const DEFAULT_REDACT_PATHS = [
  'request.headers.authorization',
  'request.headers.cookie',
  'request.headers["set-cookie"]',
  'request.headers["x-api-key"]',
  'request.headers["x-auth-token"]',
  'request.body.password',
  'request.body.newPassword',
  'request.body.token',
  'request.body.refreshToken',
];

export interface LoggerFactoryOptions {
  serviceName: string;
  level?: string;
  options?: LoggerOptions;
}

export const createLogger = (opts: LoggerFactoryOptions): Logger => {
  const loggerOptions: LoggerOptions = {
    level: opts.level ?? process.env.LOG_LEVEL ?? 'info',
    base: {
      service: opts.serviceName,
    },
    errorKey: 'error',
    redact: {
      paths: DEFAULT_REDACT_PATHS,
      censor: '[Redacted]',
    },
    ...(opts.options ?? {}),
  };

  return pino(loggerOptions);
};

export const bindLogger = (logger: Logger, bindings: Record<string, unknown>): Logger => {
  return logger.child(bindings);
};
