import type { Request, Response } from 'express';
import pinoHttp, { type HttpLogger, type Options } from 'pino-http';
import type { Logger } from 'pino';

interface RequestContext extends Request {
  requestId?: string;
  user?: { id?: string } | null;
}

type ResponseContext = Response;
type RequestLogger = HttpLogger<RequestContext, ResponseContext>;

export const createRequestLogger = (logger: Logger): RequestLogger => {
  const customProps: NonNullable<Options<RequestContext, ResponseContext>['customProps']> = (
    req: RequestContext
  ) => {
    return {
      requestId: req.requestId,
      userId: req.user?.id
    };
  };

  const options: Options<RequestContext, ResponseContext> = {
    logger: logger as unknown as Options<RequestContext, ResponseContext>['logger'],
    autoLogging: true,
    customAttributeKeys: {
      req: 'request',
      res: 'response',
      err: 'error'
    },
    customProps
  };

  return pinoHttp<RequestContext, ResponseContext>(options);
};
