import type { ErrorRequestHandler, Request } from 'express';
import type { Logger } from 'pino';

import { HttpError, problemFromUnknown } from './problem';

type RequestContext = Request & {
  requestId?: string;
};

export const createErrorHandler = (logger: Logger): ErrorRequestHandler => {
  return (err, req, res, next) => {
    if (res.headersSent) {
      return next(err);
    }

    const request = req as RequestContext;
    const problem = problemFromUnknown(err as unknown, req);
    const log = logger.child({
      requestId: request.requestId,
      problem
    });

    const errorForLog = err as unknown;

    if (problem.status >= 500) {
      log.error({ err: errorForLog }, 'Unhandled application error');
    } else if (err instanceof HttpError) {
      log.warn({ err: errorForLog }, 'Handled HTTP error');
    } else {
      log.warn({ err: errorForLog }, 'Handled error');
    }

    res.status(problem.status);
    res.type('application/problem+json');
    res.json(problem);
  };
};
