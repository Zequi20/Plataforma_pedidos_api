import pino, { Logger, LoggerOptions } from 'pino';

export interface LoggerFactoryOptions {
  serviceName: string;
  level?: string;
  options?: LoggerOptions;
}

export const createLogger = (opts: LoggerFactoryOptions): Logger => {
  const loggerOptions: LoggerOptions = {
    level: opts.level ?? process.env.LOG_LEVEL ?? 'info',
    base: {
      service: opts.serviceName
    },
    errorKey: 'error',
    ...(opts.options ?? {})
  };

  return pino(loggerOptions);
};

export const bindLogger = (logger: Logger, bindings: Record<string, unknown>): Logger => {
  return logger.child(bindings);
};
