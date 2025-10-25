import type { Request } from 'express';
import { ZodError } from 'zod';

const DEFAULT_TYPE = 'about:blank';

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
    this.title = options.title ?? 'An error occurred';
    this.detail = options.detail;
    this.instance = options.instance;
    this.extensions = options.extensions ?? {};
  }

  toProblem(): ProblemDetails {
    return {
      type: this.type,
      title: this.title,
      status: this.status,
      detail: this.detail,
      instance: this.instance,
      ...this.extensions
    };
  }
}

export const isHttpError = (error: unknown): error is HttpError => {
  return error instanceof HttpError;
};

export const problemFromUnknown = (err: unknown, req: Request): ProblemDetails => {
  if (isHttpError(err)) {
    return {
      ...err.toProblem(),
      instance: err.instance ?? req.originalUrl
    };
  }

  if (err instanceof ZodError) {
    return {
      type: 'https://zalando.github.io/problem/constraint-violation',
      title: 'Validation error',
      status: 400,
      detail: 'Request validation failed',
      instance: req.originalUrl,
      violations: err.issues.map(issue => ({
        path: issue.path.join('.'),
        message: issue.message,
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
