import type { ErrorRequestHandler, Request } from 'express';
import type { Logger } from 'pino';

import { HttpError, PROBLEM_JSON_MEDIA_TYPE, problemFromUnknown } from './problem';

type RequestContext = Request & {
  requestId?: string;
};

const REDACTED_VALUE = '[Redacted]';
const SENSITIVE_KEY_PATTERN =
  /(?:authorization|cookie|credential|password|passwd|private.?key|secret|token(?:_?hash)?$)/i;

const sanitizeLogValue = (value: unknown, seen: WeakSet<object>): unknown => {
  if (typeof value !== 'object' || value === null) {
    return value;
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (value instanceof Error) {
    const sanitizedError = new Error(value.message);
    sanitizedError.name = value.name;
    sanitizedError.stack = value.stack;

    for (const key of Object.getOwnPropertyNames(value)) {
      if (key === 'name' || key === 'message' || key === 'stack') {
        continue;
      }

      let sanitizedProperty: unknown = REDACTED_VALUE;
      if (!SENSITIVE_KEY_PATTERN.test(key)) {
        try {
          sanitizedProperty = sanitizeLogValue(
            (value as unknown as Record<string, unknown>)[key],
            seen,
          );
        } catch {
          sanitizedProperty = '[Unavailable]';
        }
      }

      Object.defineProperty(sanitizedError, key, {
        value: sanitizedProperty,
        configurable: true,
        enumerable: true,
      });
    }

    return sanitizedError;
  }

  if (Array.isArray(value)) {
    return value.map(item => sanitizeLogValue(item, seen));
  }

  const sanitized: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      sanitized[key] = REDACTED_VALUE;
      continue;
    }

    try {
      sanitized[key] = sanitizeLogValue((value as Record<string, unknown>)[key], seen);
    } catch {
      sanitized[key] = '[Unavailable]';
    }
  }

  return sanitized;
};

export const errorForLogging = (error: unknown): unknown => {
  return sanitizeLogValue(error, new WeakSet<object>());
};

export const createErrorHandler = (logger: Logger): ErrorRequestHandler => {
  return (err, req, res, next) => {
    if (res.headersSent) {
      return next(err);
    }

    const request = req as RequestContext;
    const problem = problemFromUnknown(err as unknown, req);
    if (request.requestId && problem.requestId === undefined) {
      problem.requestId = request.requestId;
    }
    const log = logger.child({
      requestId: request.requestId,
      problem,
    });

    const errorForLog = errorForLogging(err as unknown);

    if (problem.status >= 500) {
      log.error({ err: errorForLog }, 'Unhandled application error');
    } else if (err instanceof HttpError) {
      log.warn({ err: errorForLog }, 'Handled HTTP error');
    } else {
      log.warn({ err: errorForLog }, 'Handled error');
    }

    res.status(problem.status);
    res.type(PROBLEM_JSON_MEDIA_TYPE);
    res.json(problem);
  };
};
