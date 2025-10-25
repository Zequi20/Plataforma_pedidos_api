import type { ErrorRequestHandler } from 'express';
import type { Logger } from 'pino';

import { HttpError, problemFromUnknown } from './problem';

export const createErrorHandler = (logger: Logger): ErrorRequestHandler => {
  return (err, req, res, next) => {
    if (res.headersSent) {
      return next(err);
    }

    const problem = problemFromUnknown(err, req);
    const log = logger.child({
      requestId: (req as Record<string, unknown>).requestId,
      problem
    });

    if (problem.status >= 500) {
      log.error({ err }, 'Unhandled application error');
    } else if (err instanceof HttpError) {
      log.warn({ err }, 'Handled HTTP error');
    } else {
      log.warn({ err }, 'Handled error');
    }

    res.status(problem.status);
    res.type('application/problem+json');
    res.json(problem);
  };
};
