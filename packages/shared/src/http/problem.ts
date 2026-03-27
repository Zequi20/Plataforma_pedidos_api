import type { Request } from 'express';
import { STATUS_CODES } from 'node:http';
import { ZodError } from 'zod';

const DEFAULT_TYPE = 'about:blank';
const RESERVED_PROBLEM_KEYS = new Set(['type', 'title', 'status', 'detail', 'instance']);

export const PROBLEM_JSON_MEDIA_TYPE = 'application/problem+json';

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  [key: string]: unknown;
}

export interface HttpErrorOptions {
  type?: string;
  title?: string;
  detail?: string;
  instance?: string;
  extensions?: Record<string, unknown>;
}

const resolveDefaultTitle = (status: number): string => {
  const statusTitle = STATUS_CODES[status];
  if (typeof statusTitle === 'string') {
    return statusTitle;
  }

  return 'An error occurred';
};

const sanitizeExtensions = (extensions: Record<string, unknown>): Record<string, unknown> => {
  return Object.entries(extensions).reduce<Record<string, unknown>>((acc, [key, value]) => {
    if (RESERVED_PROBLEM_KEYS.has(key) || value === undefined) {
      return acc;
    }

    acc[key] = value;
    return acc;
  }, {});
};

export class HttpError extends Error {
  public readonly status: number;
  public readonly type: string;
  public readonly title: string;
  public readonly detail?: string;
  public readonly instance?: string;
  public readonly extensions: Record<string, unknown>;

  constructor(status: number, options: HttpErrorOptions = {}) {
    super(options.detail ?? options.title ?? 'HTTP Error');
    this.name = 'HttpError';
    this.status = status;
    this.type = options.type ?? DEFAULT_TYPE;
    this.title = options.title ?? resolveDefaultTitle(status);
    this.detail = options.detail;
    this.instance = options.instance;
    this.extensions = sanitizeExtensions(options.extensions ?? {});
  }

  toProblem(): ProblemDetails {
    const problem: ProblemDetails = {
      type: this.type,
      title: this.title,
      status: this.status,
    };

    if (this.detail !== undefined) {
      problem.detail = this.detail;
    }

    if (this.instance !== undefined) {
      problem.instance = this.instance;
    }

    return {
      ...problem,
      ...this.extensions
    };
  }
}

export const isHttpError = (error: unknown): error is HttpError => {
  return error instanceof HttpError;
};

export const problemFromUnknown = (err: unknown, req: Request): ProblemDetails => {
  if (isHttpError(err)) {
    const problem = {
      ...err.toProblem(),
      instance: err.instance ?? req.originalUrl
    };

    return problem;
  }

  if (err instanceof ZodError) {
    return {
      type: 'urn:apipedidos:problem:validation-error',
      title: 'Bad Request',
      status: 400,
      detail: 'Request validation failed',
      instance: req.originalUrl,
      'invalid-params': err.issues.map(issue => ({
        name: issue.path.join('.') || '(root)',
        reason: issue.message,
        code: issue.code
      }))
    };
  }

  return {
    type: DEFAULT_TYPE,
    title: 'Internal Server Error',
    status: 500,
    detail: err instanceof Error ? err.message : 'Unknown error',
    instance: req.originalUrl
  };
};
