import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import type { OutgoingHttpHeaders } from 'node:http';

import type { AuthenticatedUser } from '../rbac/roles';
import { HttpError } from '../http/problem';
import {
  IDEMPOTENCY_HEADER,
  IDEMPOTENCY_TTL_SECONDS,
  type IdempotencyStore,
  type StoredIdempotentResponse,
  type IdempotencyContext,
} from './types';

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

const normalizeHeaders = (headers: OutgoingHttpHeaders): Record<string, string> => {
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

const buildRequestHash = (req: Request, normalizedBody: NormalizedBody): string => {
  const method = req.method.toUpperCase();
  const path = req.originalUrl ?? req.url ?? '';

  return createHash('sha256')
    .update(method)
    .update('|')
    .update(path)
    .update('|')
    .update(normalizedBody.payload ?? '')
    .update('|')
    .update(normalizedBody.isBase64Encoded ? '1' : '0')
    .digest('hex');
};

export interface IdempotencyOptions {
  /** Public endpoints must explicitly opt in; protected routes use the stable user id. */
  scope?: (req: Request) => string;
  beforeReplay?: (req: Request, stored: StoredIdempotentResponse) => Promise<void>;
  fingerprint?: (req: Request) => unknown;
}

const contexts = new WeakMap<Request, IdempotencyContext>();
export const getIdempotencyContext = (req: Request): IdempotencyContext | undefined =>
  contexts.get(req);

export const createIdempotencyMiddleware = (
  store: IdempotencyStore,
  options: IdempotencyOptions = {},
): RequestHandler => {
  const handler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!MUTATING_METHODS.has(req.method.toUpperCase())) return next();
    const rawKey = req.header(IDEMPOTENCY_HEADER);
    if (rawKey === undefined) return next();
    const clientKey = rawKey.trim();
    if (!clientKey || clientKey.length > 256) {
      throw new HttpError(400, {
        title: 'Invalid idempotency key',
        detail: 'Idempotency-Key must contain 1 to 256 characters',
      });
    }
    const user = (req as Request & { user?: AuthenticatedUser }).user;
    const scope = options.scope
      ? options.scope(req)
      : (() => {
          if (!user || !Number.isSafeInteger(user.id) || user.id <= 0) {
            throw new HttpError(401, {
              title: 'Unauthorized',
              detail: 'Authenticate before using idempotency',
            });
          }
          return `user:${user.id}`;
        })();
    // Versioned keys never read the legacy cache, which has no authenticated owner.
    const key =
      'v2:' +
      createHash('sha256')
        .update(
          JSON.stringify([scope, req.method.toUpperCase(), req.originalUrl ?? req.url, clientKey]),
        )
        .digest('hex');
    const requestHash = buildRequestHash(
      req,
      normalizeBody(options.fingerprint ? options.fingerprint(req) : req.body),
    );

    const replay = async (stored: StoredIdempotentResponse | null): Promise<boolean> => {
      if (!stored || (stored.expiresAt && Date.parse(stored.expiresAt) <= Date.now())) return false;
      if (stored.requestHash !== requestHash) {
        throw new HttpError(409, {
          title: 'Idempotency conflict',
          detail: 'This Idempotency-Key was already used with a different request payload',
        });
      }
      await options.beforeReplay?.(req, stored);
      res.set(stored.headers);
      res.setHeader('x-idempotent-replay', 'true');
      res.status(stored.statusCode);
      res.send(restoreBody(stored.body, stored.isBase64Encoded, stored.headers['content-type']));
      return true;
    };
    if (await replay(await store.get(key))) return;
    const token = randomUUID();
    if (!(await store.acquireLock(key, IDEMPOTENCY_TTL_SECONDS, token))) {
      // A commit may have finished between the initial lookup and lock acquisition.
      if (await replay(await store.get(key))) return;
      throw new HttpError(409, {
        title: 'Duplicate idempotency key',
        detail: 'The provided Idempotency-Key is currently being processed',
      });
    }
    try {
      // Close the lookup/acquire race after another request persisted and unlocked.
      if (await replay(await store.get(key))) {
        await store.releaseLock(key, token);
        return;
      }
    } catch (error) {
      await store.releaseLock(key, token);
      throw error;
    }

    contexts.set(req, { key, requestHash, lockToken: token });
    const originalSend = res.send;
    let responding = false;
    res.send = function (body: unknown): Response {
      if (responding) return res;
      responding = true;
      const statusCode = res.statusCode;
      const normalized = normalizeBody(body);
      const headers = normalizeHeaders(res.getHeaders());
      // Persist only replay-safe representation headers, never cookies or credentials.
      const storedHeaders: Record<string, string> = {};
      if (headers['content-type']) storedHeaders['content-type'] = headers['content-type'];
      else if (body !== undefined)
        storedHeaders['content-type'] =
          typeof body === 'object' ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8';
      if (headers.location) storedHeaders.location = headers.location;
      void (async () => {
        try {
          // Never cache auth/validation failures. Persist BEFORE acknowledging success.
          if (statusCode >= 200 && statusCode < 300) {
            await store.set(
              key,
              {
                statusCode,
                headers: storedHeaders,
                body: normalized.payload,
                createdAt: new Date().toISOString(),
                expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_SECONDS * 1000).toISOString(),
                isBase64Encoded: normalized.isBase64Encoded,
                requestHash,
              },
              IDEMPOTENCY_TTL_SECONDS,
              token,
            );
          }
          if (statusCode < 500) await store.releaseLock(key, token);
          res.send = originalSend;
          originalSend.call(res, body);
        } catch (error) {
          res.send = originalSend;
          // A failed persistence leaves the lock until TTL; do not re-execute an uncertain mutation.
          next(error);
        }
      })();
      return res;
    };
    // A disconnected client must not unlock while its mutation is still running.
    next();
  };
  return (req, res, next): void => {
    void handler(req, res, next).catch(next);
  };
};
