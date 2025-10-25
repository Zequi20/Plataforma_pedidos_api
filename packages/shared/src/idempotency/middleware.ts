import type { NextFunction, Request, Response } from 'express';
import { Buffer } from 'node:buffer';

import { HttpError } from '../http/problem';
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_TTL_SECONDS, type IdempotencyStore } from './types';

const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

interface NormalizedBody {
  payload: string;
  isBase64Encoded: boolean;
}

const normalizeBody = (body: unknown): NormalizedBody => {
  if (body === undefined || body === null) {
    return { payload: '', isBase64Encoded: false };
  }

  if (typeof body === 'string') {
    return { payload: body, isBase64Encoded: false };
  }

  if (Buffer.isBuffer(body)) {
    return { payload: body.toString('base64'), isBase64Encoded: true };
  }

  return { payload: JSON.stringify(body), isBase64Encoded: false };
};

const restoreBody = (body: string, isBase64Encoded?: boolean, contentType?: string): unknown => {
  if (!body) {
    return body;
  }

  if (isBase64Encoded) {
    return Buffer.from(body, 'base64');
  }

  if (contentType?.includes('application/json')) {
    try {
      return JSON.parse(body);
    } catch {
      return body;
    }
  }

  return body;
};

const normalizeHeaders = (headers: Record<string, number | string | string[]>): Record<string, string> => {
  return Object.entries(headers).reduce<Record<string, string>>((acc, [key, value]) => {
    if (value === undefined) {
      return acc;
    }

    if (Array.isArray(value)) {
      acc[key.toLowerCase()] = value.join(', ');
      return acc;
    }

    acc[key.toLowerCase()] = value.toString();
    return acc;
  }, {});
};

export const createIdempotencyMiddleware = (store: IdempotencyStore) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!MUTATING_METHODS.has(req.method.toUpperCase())) {
      return next();
    }

    const key = req.header(IDEMPOTENCY_HEADER);

    if (!key) {
      return next();
    }

    const sanitizedKey = key.trim();

    if (sanitizedKey.length === 0) {
      return next(
        new HttpError(400, {
          title: 'Invalid idempotency key',
          detail: 'Idempotency-Key header cannot be empty'
        })
      );
    }

    const existing = await store.get(sanitizedKey);

    if (existing) {
      res.setHeader('x-idempotent-replay', 'true');
      res.set(existing.headers);
      res.status(existing.statusCode);

      const contentType = existing.headers['content-type'];
      const body = restoreBody(existing.body, existing.isBase64Encoded, contentType);

      if (Buffer.isBuffer(body)) {
        res.send(body);
        return;
      }

      if (typeof body === 'object' && body !== null) {
        res.json(body);
      } else {
        res.send(body);
      }

      return;
    }

    const acquired = await store.acquireLock(sanitizedKey, IDEMPOTENCY_TTL_SECONDS);
    if (!acquired) {
      return next(
        new HttpError(409, {
          title: 'Duplicate idempotency key',
          detail: 'The provided Idempotency-Key is currently being processed'
        })
      );
    }

    let serializedBody: NormalizedBody = { payload: '', isBase64Encoded: false };
    let shouldPersist = false;
    const release = async () => {
      await store.releaseLock(sanitizedKey);
    };

    const originalJson = res.json.bind(res);
    const originalSend = res.send.bind(res);

    res.json = body => {
      serializedBody = normalizeBody(body);
      shouldPersist = true;
      return originalJson(body);
    };

    res.send = body => {
      serializedBody = normalizeBody(body);
      shouldPersist = true;
      return originalSend(body);
    };

    const cleanup = async () => {
      res.off('finish', onFinish);
      res.off('close', onClose);
      await release();
    };

    const onFinish = async () => {
      try {
        if (!shouldPersist || res.statusCode >= 500) {
          return;
        }

        const headers = normalizeHeaders(res.getHeaders());
        await store.set(
          sanitizedKey,
          {
            statusCode: res.statusCode,
            headers,
            body: serializedBody.payload,
            createdAt: new Date().toISOString(),
            isBase64Encoded: serializedBody.isBase64Encoded
          },
          IDEMPOTENCY_TTL_SECONDS
        );
      } finally {
        await cleanup();
      }
    };

    const onClose = async () => {
      await cleanup();
    };

    res.on('finish', onFinish);
    res.on('close', onClose);

    return next();
  };
};
