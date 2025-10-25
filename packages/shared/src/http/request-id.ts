import type { RequestHandler } from 'express';
import { randomUUID } from 'crypto';

const REQUEST_ID_HEADER = 'x-request-id';

export const requestIdMiddleware: RequestHandler = (req, res, next) => {
  const clientRequestId = req.header(REQUEST_ID_HEADER);
  const requestId = clientRequestId && clientRequestId.trim().length > 0 ? clientRequestId : randomUUID();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  next();
};
