import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { errorForLogging } from '../src/http/error-handler';
import { HttpError, problemFromUnknown } from '../src/http/problem';

const request = (method = 'POST'): Request =>
  ({
    method,
    originalUrl: '/api/v1/resources',
  }) as Request;

const prismaError = (
  code: string,
  meta?: Record<string, unknown>,
  name = 'PrismaClientKnownRequestError',
): Error & Record<string, unknown> => {
  return Object.assign(new Error('Technical Prisma error'), {
    name,
    code,
    clientVersion: '5.20.0',
    meta,
  });
};

describe('problemFromUnknown', () => {
  it('preserves the existing HttpError contract and adds a textual message', () => {
    const error = new HttpError(409, {
      type: 'urn:y4pido:problem:domain-conflict',
      title: 'Domain conflict',
      detail: 'Existing domain message',
      extensions: {
        code: 'DOMAIN_CONFLICT',
        details: { reason: 'safe' },
      },
    });

    const problem = problemFromUnknown(error, request());

    expect(problem).toMatchObject({
      type: 'urn:y4pido:problem:domain-conflict',
      title: 'Domain conflict',
      status: 409,
      detail: 'Existing domain message',
      message: 'Existing domain message',
      instance: '/api/v1/resources',
      code: 'DOMAIN_CONFLICT',
      details: { reason: 'safe' },
    });
    expect(typeof problem.status).toBe('number');
    expect(typeof problem.detail).toBe('string');
    expect(typeof problem.message).toBe('string');
    expect('field' in problem).toBe(false);
  });

  it('normalizes a missing Zod field while retaining invalid-params and detail', () => {
    const result = z.object({ emailAddress: z.string() }).safeParse({});
    if (result.success) {
      throw new Error('Expected schema validation to fail');
    }

    const problem = problemFromUnknown(result.error, request());

    expect(problem).toMatchObject({
      type: 'urn:apipedidos:problem:validation-error',
      title: 'Bad Request',
      status: 400,
      detail: 'Request validation failed',
      message: 'Falta completar el campo "email address".',
      code: 'REQUIRED_FIELD',
      field: 'emailAddress',
    });
    expect(problem['invalid-params']).toEqual([
      expect.objectContaining({ name: 'emailAddress', code: 'invalid_type' }),
    ]);
  });

  it('normalizes an invalid Zod format and makes snake_case readable', () => {
    const result = z.object({ document_number: z.string().email() }).safeParse({
      document_number: 'not-an-email',
    });
    if (result.success) {
      throw new Error('Expected schema validation to fail');
    }

    const problem = problemFromUnknown(result.error, request());

    expect(problem).toMatchObject({
      status: 400,
      message: 'El formato del campo "document number" no es válido.',
      code: 'INVALID_FORMAT',
      field: 'document_number',
    });
  });

  it('normalizes Prisma duplicate errors, including structured primary-key conflicts', () => {
    const duplicate = problemFromUnknown(
      prismaError('P2002', { target: ['emailAddress'] }),
      request(),
    );
    const primaryKeyDuplicate = problemFromUnknown(
      prismaError('P2002', { target: 'User_pkey' }),
      request(),
    );

    expect(duplicate).toMatchObject({
      status: 409,
      message: 'Ya existe un registro con el mismo valor en "email address".',
      code: 'RESOURCE_ALREADY_EXISTS',
      field: 'emailAddress',
    });
    expect(primaryKeyDuplicate).toMatchObject({
      status: 409,
      message: 'Ya existe un registro con el mismo valor.',
      code: 'RESOURCE_ALREADY_EXISTS',
    });
    expect('field' in primaryKeyDuplicate).toBe(false);
    expect(primaryKeyDuplicate.message).not.toContain('pkey');
  });

  it('normalizes invalid foreign keys without exposing constraint names', () => {
    const problem = problemFromUnknown(
      prismaError('P2003', { field_name: 'Order_productId_fkey (index)' }),
      request('POST'),
    );

    expect(problem).toMatchObject({
      status: 409,
      message: 'Uno de los datos relacionados no corresponde a un registro existente.',
      code: 'INVALID_RELATION',
    });
    expect('field' in problem).toBe(false);
    expect(problem.message).not.toContain('Order');
  });

  it('classifies a foreign-key conflict during deletion as a related record conflict', () => {
    const problem = problemFromUnknown(prismaError('P2003'), request('DELETE'));

    expect(problem).toMatchObject({
      status: 409,
      message: 'Este registro está relacionado con otros datos y no puede eliminarse.',
      code: 'RELATED_RESOURCE_CONFLICT',
    });
  });

  it('normalizes a required Prisma field from structured metadata', () => {
    const problem = problemFromUnknown(
      prismaError('P2011', { path: ['data', 'productId'] }),
      request(),
    );

    expect(problem).toMatchObject({
      status: 400,
      message: 'Falta completar el campo "product id".',
      code: 'REQUIRED_FIELD',
      field: 'productId',
    });
  });

  it('normalizes a missing Prisma record', () => {
    const problem = problemFromUnknown(
      prismaError('P2025', { cause: 'Internal detail' }),
      request(),
    );

    expect(problem).toMatchObject({
      status: 404,
      message: 'No se encontró el registro solicitado.',
      code: 'RESOURCE_NOT_FOUND',
    });
    expect(problem.message).not.toContain('Internal detail');
  });

  it('normalizes Prisma initialization and connection failures', () => {
    const problem = problemFromUnknown(
      prismaError('P1001', undefined, 'PrismaClientInitializationError'),
      request(),
    );

    expect(problem).toMatchObject({
      status: 503,
      message: 'No se pudo conectar con la base de datos. Inténtalo nuevamente más tarde.',
      code: 'DATABASE_UNAVAILABLE',
    });
  });

  it('uses a safe fallback for unknown errors and keeps field optional', () => {
    const problem = problemFromUnknown(
      new Error('SELECT password_hash FROM users failed at internal_table'),
      request(),
    );

    expect(problem).toMatchObject({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      detail:
        'No pudimos completar la operación. Verifica los datos ingresados o inténtalo nuevamente.',
      message:
        'No pudimos completar la operación. Verifica los datos ingresados o inténtalo nuevamente.',
      code: 'INTERNAL_ERROR',
    });
    expect('field' in problem).toBe(false);
    expect(JSON.stringify(problem)).not.toContain('password_hash');
    expect(typeof problem.message).toBe('string');
  });
});

describe('errorForLogging', () => {
  it('retains technical diagnostics while redacting sensitive properties', () => {
    const original = Object.assign(new Error('Database operation failed'), {
      code: 'P2002',
      meta: {
        target: ['email'],
        password: 'do-not-log',
      },
      refreshToken: 'do-not-log-either',
      token: 'do-not-log-this-token',
    });

    const logged = errorForLogging(original) as Record<string, unknown>;

    expect(logged).toMatchObject({
      name: 'Error',
      message: 'Database operation failed',
      code: 'P2002',
      meta: {
        target: ['email'],
        password: '[Redacted]',
      },
      refreshToken: '[Redacted]',
      token: '[Redacted]',
    });
    expect(typeof logged.stack).toBe('string');
  });
});
