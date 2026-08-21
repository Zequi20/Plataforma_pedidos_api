import type { Request } from 'express';
import { STATUS_CODES } from 'node:http';
import { ZodError } from 'zod';

const DEFAULT_TYPE = 'about:blank';
const INTERNAL_ERROR_MESSAGE =
  'No pudimos completar la operación. Verifica los datos ingresados o inténtalo nuevamente.';
const RESERVED_PROBLEM_KEYS = new Set(['type', 'title', 'status', 'detail', 'instance', 'message']);
const PRISMA_UNAVAILABLE_ERROR_NAMES = new Set([
  'PrismaClientInitializationError',
  'PrismaClientRustPanicError',
]);
const PRISMA_UNAVAILABLE_CODES = new Set([
  'P1000',
  'P1001',
  'P1002',
  'P1003',
  'P1008',
  'P1011',
  'P1017',
  'P2024',
]);
const FIELD_CONSTRAINT_SUFFIX = /_(?:fkey|key|pkey|idx|index)$/i;
const FIELD_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

type UnknownRecord = Record<string, unknown>;

export const PROBLEM_JSON_MEDIA_TYPE = 'application/problem+json';

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  message: string;
  detail?: string;
  instance?: string;
  code?: string;
  field?: string;
  [key: string]: unknown;
}

export interface HttpErrorOptions {
  type?: string;
  title?: string;
  detail?: string;
  instance?: string;
  extensions?: Record<string, unknown>;
}

interface NormalizedProblemOptions {
  status: number;
  code: string;
  message: string;
  request: Request;
  field?: string;
  type?: string;
  detail?: string;
}

const isRecord = (value: unknown): value is UnknownRecord => {
  return typeof value === 'object' && value !== null;
};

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

const defaultCodeForStatus = (status: number): string | undefined => {
  switch (status) {
    case 400:
      return 'INVALID_REQUEST';
    case 401:
      return 'AUTHENTICATION_REQUIRED';
    case 403:
      return 'OPERATION_NOT_ALLOWED';
    case 404:
      return 'RESOURCE_NOT_FOUND';
    case 409:
      return 'RESOURCE_CONFLICT';
    case 503:
      return 'SERVICE_UNAVAILABLE';
    default:
      return undefined;
  }
};

const createNormalizedProblem = ({
  status,
  code,
  message,
  request,
  field,
  type = DEFAULT_TYPE,
  detail = message,
}: NormalizedProblemOptions): ProblemDetails => {
  const problem: ProblemDetails = {
    type,
    title: resolveDefaultTitle(status),
    status,
    detail,
    message,
    instance: request.originalUrl,
    code,
  };

  if (field !== undefined) {
    problem.field = field;
  }

  return problem;
};

const sanitizeFieldName = (candidate: unknown): string | undefined => {
  if (typeof candidate !== 'string') {
    return undefined;
  }

  const segments = candidate.trim().split('.');
  const field = segments.at(-1);
  if (
    !field ||
    field.length > 100 ||
    !FIELD_NAME_PATTERN.test(field) ||
    FIELD_CONSTRAINT_SUFFIX.test(field)
  ) {
    return undefined;
  }

  return field;
};

const findFieldCandidate = (value: unknown, preferLast = false): string | undefined => {
  if (Array.isArray(value)) {
    const values = value as unknown[];
    const candidates = preferLast ? values.slice().reverse() : values;
    for (const candidate of candidates) {
      const field = sanitizeFieldName(candidate);
      if (field !== undefined) {
        return field;
      }
    }
    return undefined;
  }

  return sanitizeFieldName(value);
};

const fieldFromPrismaMeta = (error: UnknownRecord, keys: string[]): string | undefined => {
  const meta = isRecord(error.meta) ? error.meta : undefined;
  if (!meta) {
    return undefined;
  }

  for (const key of keys) {
    const field = findFieldCandidate(meta[key], key === 'path');
    if (field !== undefined) {
      return field;
    }
  }

  return undefined;
};

const fieldLabel = (field: string): string => {
  return field
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLocaleLowerCase('es');
};

const quotedField = (field: string | undefined): string => {
  return field === undefined ? '' : ` en "${fieldLabel(field)}"`;
};

const isPrismaError = (error: UnknownRecord): boolean => {
  const name = typeof error.name === 'string' ? error.name : '';
  const code = typeof error.code === 'string' ? error.code : '';

  return (
    name.startsWith('PrismaClient') ||
    (typeof error.clientVersion === 'string' && /^P\d{4}$/.test(code))
  );
};

const normalizePrismaError = (error: UnknownRecord, req: Request): ProblemDetails | undefined => {
  if (!isPrismaError(error)) {
    return undefined;
  }

  const name = typeof error.name === 'string' ? error.name : '';
  const code = typeof error.code === 'string' ? error.code : '';

  if (PRISMA_UNAVAILABLE_ERROR_NAMES.has(name) || PRISMA_UNAVAILABLE_CODES.has(code)) {
    return createNormalizedProblem({
      status: 503,
      code: 'DATABASE_UNAVAILABLE',
      message: 'No se pudo conectar con la base de datos. Inténtalo nuevamente más tarde.',
      request: req,
    });
  }

  if (name === 'PrismaClientValidationError') {
    return createNormalizedProblem({
      status: 400,
      code: 'INVALID_REQUEST',
      message: 'Los datos ingresados no son válidos.',
      request: req,
    });
  }

  switch (code) {
    case 'P2002': {
      const field = fieldFromPrismaMeta(error, ['target', 'fields', 'field_name']);
      return createNormalizedProblem({
        status: 409,
        code: 'RESOURCE_ALREADY_EXISTS',
        message: `Ya existe un registro con el mismo valor${quotedField(field)}.`,
        request: req,
        field,
      });
    }
    case 'P2003': {
      const field = fieldFromPrismaMeta(error, ['field_name', 'fields', 'constraint']);
      if (req.method.toUpperCase() === 'DELETE') {
        return createNormalizedProblem({
          status: 409,
          code: 'RELATED_RESOURCE_CONFLICT',
          message: 'Este registro está relacionado con otros datos y no puede eliminarse.',
          request: req,
          field,
        });
      }

      return createNormalizedProblem({
        status: 409,
        code: 'INVALID_RELATION',
        message:
          field === undefined
            ? 'Uno de los datos relacionados no corresponde a un registro existente.'
            : `El valor indicado en "${fieldLabel(field)}" no corresponde a un registro existente.`,
        request: req,
        field,
      });
    }
    case 'P2011':
    case 'P2012': {
      const field = fieldFromPrismaMeta(error, ['path', 'constraint', 'field_name']);
      return createNormalizedProblem({
        status: 400,
        code: 'REQUIRED_FIELD',
        message:
          field === undefined
            ? 'Falta completar un campo obligatorio.'
            : `Falta completar el campo "${fieldLabel(field)}".`,
        request: req,
        field,
      });
    }
    case 'P2001':
    case 'P2025':
      return createNormalizedProblem({
        status: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: 'No se encontró el registro solicitado.',
        request: req,
      });
    case 'P2014':
      return createNormalizedProblem({
        status: 409,
        code: 'RELATED_RESOURCE_CONFLICT',
        message: 'Este registro está relacionado con otros datos y no puede modificarse.',
        request: req,
      });
    default:
      return undefined;
  }
};

const zodField = (error: ZodError): string | undefined => {
  const path = error.issues[0]?.path;
  if (!path || path.length === 0) {
    return undefined;
  }

  return path.map(segment => String(segment)).join('.');
};

const zodFieldLabel = (error: ZodError, field: string | undefined): string | undefined => {
  const path = error.issues[0]?.path;
  if (path) {
    for (const segment of [...path].reverse()) {
      const candidate = sanitizeFieldName(segment);
      if (candidate !== undefined) {
        return fieldLabel(candidate);
      }
    }
  }

  return field === undefined ? undefined : fieldLabel(field);
};

const normalizeZodError = (error: ZodError, req: Request): ProblemDetails => {
  const issue = error.issues[0];
  const field = zodField(error);
  const label = zodFieldLabel(error, field);
  const isRequired = issue?.code === 'invalid_type' && issue.received === 'undefined';
  const issueCode = issue?.code as string | undefined;
  const isFormat = issueCode === 'invalid_string' || issueCode === 'invalid_format';

  let code = 'VALIDATION_ERROR';
  let message = label
    ? `El valor ingresado en "${label}" no es válido.`
    : 'Los datos ingresados no son válidos.';

  if (isRequired) {
    code = 'REQUIRED_FIELD';
    message = label
      ? `Falta completar el campo "${label}".`
      : 'Falta completar un campo obligatorio.';
  } else if (isFormat) {
    code = 'INVALID_FORMAT';
    message = label
      ? `El formato del campo "${label}" no es válido.`
      : 'Uno de los valores ingresados tiene un formato incorrecto.';
  }

  const problem = createNormalizedProblem({
    status: 400,
    code,
    message,
    request: req,
    field,
    type: 'urn:apipedidos:problem:validation-error',
    detail: 'Request validation failed',
  });

  problem['invalid-params'] = error.issues.map(currentIssue => ({
    name: currentIssue.path.join('.') || '(root)',
    reason: currentIssue.message,
    code: currentIssue.code,
  }));

  return problem;
};

const normalizeMalformedBodyError = (error: unknown, req: Request): ProblemDetails | undefined => {
  if (!isRecord(error)) {
    return undefined;
  }

  const status = error.status ?? error.statusCode;
  if (status !== 400 || error.type !== 'entity.parse.failed') {
    return undefined;
  }

  return createNormalizedProblem({
    status: 400,
    code: 'INVALID_REQUEST',
    message: 'El cuerpo de la solicitud no contiene datos válidos.',
    request: req,
  });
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
      message: this.detail ?? this.title,
    };

    if (this.detail !== undefined) {
      problem.detail = this.detail;
    }

    if (this.instance !== undefined) {
      problem.instance = this.instance;
    }

    return {
      ...problem,
      ...this.extensions,
      message: problem.message,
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
      instance: err.instance ?? req.originalUrl,
    };
    const defaultCode = defaultCodeForStatus(problem.status);

    if (problem.code === undefined && defaultCode !== undefined) {
      problem.code = defaultCode;
    }

    return problem;
  }

  if (err instanceof ZodError) {
    return normalizeZodError(err, req);
  }

  if (isRecord(err)) {
    const prismaProblem = normalizePrismaError(err, req);
    if (prismaProblem !== undefined) {
      return prismaProblem;
    }
  }

  const malformedBodyProblem = normalizeMalformedBodyError(err, req);
  if (malformedBodyProblem !== undefined) {
    return malformedBodyProblem;
  }

  return createNormalizedProblem({
    status: 500,
    code: 'INTERNAL_ERROR',
    message: INTERNAL_ERROR_MESSAGE,
    request: req,
  });
};
