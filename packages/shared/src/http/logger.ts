import pinoHttp from 'pino-http';
import type { Logger } from 'pino';

export const createRequestLogger = (logger: Logger) =>
  pinoHttp({
    logger,
    autoLogging: true,
    customAttributeKeys: {
      req: 'request',
      res: 'response',
      err: 'error'
    },
    customProps: req => {
      return {
        requestId: req.requestId,
        userId: req.user?.id
      };
    }
  });
