import type { RequestHandler } from 'express';

import { HttpError } from './problem';

export const createNotFoundHandler = (): RequestHandler => {
  return (req, _res, next) => {
    next(
      new HttpError(404, {
        detail: `Route ${req.method} ${req.originalUrl} was not found`
      })
    );
  };
};
