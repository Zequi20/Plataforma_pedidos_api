import type { PrismaClient } from '#prisma/client';
import type { Request, Response } from 'express';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import type { TokenService } from '../src/modules/auth/token-service';
import { LegalController } from '../src/modules/legal/legal-controller';
import type { LegalConfig } from '../src/modules/legal/legal-pages';
import type { UserService } from '../src/modules/users/user-service';

const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as Logger;

const config: LegalConfig = {
  brandName: 'El Ponce',
  entityName: 'Ponce <S.A.>',
  contactEmail: 'privacidad@example.com',
};

const createResponse = () => {
  const res = {
    statusCode: 0,
    contentType: '',
    body: undefined as unknown,
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    type: vi.fn((value: string) => {
      res.contentType = value;
      return res;
    }),
    send: vi.fn((body: unknown) => {
      res.body = body;
      return res;
    }),
    json: vi.fn((body: unknown) => {
      res.body = body;
      return res;
    }),
  };
  return res;
};

const asRequest = (value: Partial<Request>) => value as Request;
const asResponse = (value: ReturnType<typeof createResponse>) => value as unknown as Response;

interface Mocks {
  prisma?: Record<string, unknown>;
  userService?: Partial<UserService>;
  tokenService?: Partial<TokenService>;
  config?: LegalConfig | null;
}

const buildController = (mocks: Mocks = {}) =>
  new LegalController(
    (mocks.prisma ?? {}) as unknown as PrismaClient,
    logger,
    (mocks.userService ?? {}) as UserService,
    (mocks.tokenService ?? {}) as TokenService,
    mocks.config === undefined ? config : mocks.config,
  );

describe('legal pages', () => {
  it('answers 503 until the legal identity is configured', () => {
    const res = createResponse();

    buildController({ config: null }).privacyPolicy(asRequest({}), asResponse(res));

    expect(res.statusCode).toBe(503);
    expect(res.body).toContain('Página no disponible');
  });

  it('renders the privacy policy with the escaped legal identity', () => {
    const res = createResponse();

    buildController().privacyPolicy(asRequest({}), asResponse(res));

    expect(res.statusCode).toBe(200);
    expect(res.contentType).toBe('html');
    expect(res.body).toContain('Ponce &lt;S.A.&gt;');
    expect(res.body).toContain('mailto:privacidad@example.com');
    expect(res.body).toContain('/legal/eliminar-cuenta');
    // Must match the OUTBOX_RETENTION_MS ceiling in auth-svc and orders-svc.
    expect(res.body).toContain('en un máximo de 7 días');
  });

  it('renders the deletion form', () => {
    const res = createResponse();

    buildController().deletionForm(asRequest({}), asResponse(res));

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('method="post" action="/legal/eliminar-cuenta"');
  });
});

describe('account deletion requests from the web form', () => {
  it('stores the request with the matched account', async () => {
    const create = vi.fn().mockResolvedValue({ id: 3 });
    const prisma = {
      accountDeletionRequest: { findFirst: vi.fn().mockResolvedValue(null), create },
    };
    const findActiveUserIdByEmail = vi.fn().mockResolvedValue(40);
    const res = createResponse();

    await buildController({
      prisma,
      userService: { findActiveUserIdByEmail },
    }).submitDeletionRequest(
      asRequest({ body: { email: ' Repartidor@Example.com ', reason: 'Ya no reparto' } }),
      asResponse(res),
    );

    expect(findActiveUserIdByEmail).toHaveBeenCalledWith('repartidor@example.com');
    expect(create).toHaveBeenCalledWith({
      data: { email: 'repartidor@example.com', reason: 'Ya no reparto', userId: 40 },
      select: { id: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Recibimos tu solicitud');
  });

  it('does not duplicate a pending request for the same email', async () => {
    const create = vi.fn();
    const prisma = {
      accountDeletionRequest: { findFirst: vi.fn().mockResolvedValue({ id: 1 }), create },
    };
    const res = createResponse();

    await buildController({ prisma }).submitDeletionRequest(
      asRequest({ body: { email: 'cliente@example.com' } }),
      asResponse(res),
    );

    expect(create).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
  });

  it('ignores submissions that fill the hidden field', async () => {
    const findFirst = vi.fn();
    const res = createResponse();

    await buildController({
      prisma: { accountDeletionRequest: { findFirst } },
    }).submitDeletionRequest(
      asRequest({ body: { email: 'bot@example.com', website: 'http://spam' } }),
      asResponse(res),
    );

    expect(findFirst).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
  });

  it('shows the form again when the email is invalid', async () => {
    const res = createResponse();

    await buildController().submitDeletionRequest(
      asRequest({ body: { email: 'no-es-un-correo', reason: '<b>x</b>' } }),
      asResponse(res),
    );

    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('Ingresa el correo de tu cuenta.');
    expect(res.body).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
});

describe('resolving deletion requests', () => {
  const admin = { id: 1, role: 'ADMIN', roles: ['ADMIN'], permissions: [] };

  const buildPrisma = (request: Record<string, unknown> | null) => {
    const tx = {
      accountDeletionRequest: {
        findUnique: vi.fn().mockResolvedValue(request),
        update: vi.fn().mockImplementation(({ data }) => Promise.resolve({ ...request, ...data })),
      },
      passwordResetToken: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      outboxEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: vi.fn((callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    return { prisma, tx };
  };

  it('completing a request erases the account and emits auth.user.deleted', async () => {
    const { prisma, tx } = buildPrisma({
      id: 5,
      email: 'repartidor@example.com',
      userId: 40,
      status: 'PENDING',
    });
    const deletedAt = new Date('2026-10-17T12:00:00.000Z');
    const deleteAccountAsAdmin = vi.fn().mockResolvedValue(deletedAt);
    const revokeAllForUser = vi.fn().mockResolvedValue(undefined);
    const res = createResponse();

    await buildController({
      prisma,
      userService: { deleteAccountAsAdmin },
      tokenService: { revokeAllForUser },
    }).resolveRequest(
      asRequest({
        user: admin,
        params: { requestId: '5' },
        body: { status: 'COMPLETED' },
      } as never),
      asResponse(res),
    );

    expect(deleteAccountAsAdmin).toHaveBeenCalledWith(40, tx);
    expect(revokeAllForUser).toHaveBeenCalledWith(40, tx);
    expect(tx.passwordResetToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 40 } });
    expect(tx.outboxEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: 'auth.user.deleted',
          aggregateId: '40',
          payload: { userId: 40, deletedAt: deletedAt.toISOString() },
        }),
      }),
    );
    expect(tx.accountDeletionRequest.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: expect.objectContaining({ status: 'COMPLETED', resolvedById: 1 }),
    });
    expect(res.statusCode).toBe(200);
    expect((res.body as { erasedUserId: number }).erasedUserId).toBe(40);
  });

  it('rejecting a request leaves the account untouched', async () => {
    const { prisma, tx } = buildPrisma({
      id: 6,
      email: 'cliente@example.com',
      userId: 41,
      status: 'PENDING',
    });
    const deleteAccountAsAdmin = vi.fn();
    const res = createResponse();

    await buildController({ prisma, userService: { deleteAccountAsAdmin } }).resolveRequest(
      asRequest({ user: admin, params: { requestId: '6' }, body: { status: 'REJECTED' } } as never),
      asResponse(res),
    );

    expect(deleteAccountAsAdmin).not.toHaveBeenCalled();
    expect(tx.outboxEvent.create).not.toHaveBeenCalled();
    expect(tx.accountDeletionRequest.update).toHaveBeenCalledWith({
      where: { id: 6 },
      data: expect.objectContaining({ status: 'REJECTED' }),
    });
  });

  it('refuses to resolve a request twice', async () => {
    const { prisma } = buildPrisma({
      id: 7,
      email: 'cliente@example.com',
      userId: 41,
      status: 'COMPLETED',
    });

    await expect(
      buildController({ prisma }).resolveRequest(
        asRequest({
          user: admin,
          params: { requestId: '7' },
          body: { status: 'COMPLETED' },
        } as never),
        asResponse(createResponse()),
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
});
