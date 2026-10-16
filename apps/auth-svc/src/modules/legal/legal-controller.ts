import { Prisma } from '#prisma/client';
import type { AccountDeletionRequestStatus, PrismaClient } from '#prisma/client';
import type { Request, Response } from 'express';
import type { Logger } from 'pino';
import { z } from 'zod';

import { AUTH_EVENT_TYPES, createOutboxEvent, HttpError } from '@apipedidos/shared';
import type { AuthenticatedUser } from '@apipedidos/shared';

import type { TokenService } from '../auth/token-service.js';
import { persistOutboxEvent } from '../outbox/persist-outbox-event.js';
import type { UserService } from '../users/user-service.js';
import {
  type LegalConfig,
  renderDeletionRequestPage,
  renderDeletionRequestReceived,
  renderPrivacyPolicy,
  renderUnavailablePage,
} from './legal-pages.js';

const deletionFormSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  reason: z
    .string()
    .trim()
    .max(500)
    .optional()
    .transform(value => (value ? value : undefined)),
  website: z.string().optional(),
});

const listQuerySchema = z.object({
  status: z.enum(['PENDING', 'COMPLETED', 'REJECTED']).default('PENDING'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const resolveBodySchema = z.object({
  status: z.enum(['COMPLETED', 'REJECTED']),
});

const requestIdSchema = z.coerce.number().int().positive();

const sendHtml = (res: Response, status: number, html: string): void => {
  res.status(status).type('html').send(html);
};

const requireAdmin = (req: Request): AuthenticatedUser => {
  const user = req.user;
  if (!user) {
    throw new HttpError(401, { title: 'Unauthorized', detail: 'User session not found' });
  }
  return user;
};

/**
 * Privacy policy, public account deletion form and the admin endpoints that
 * resolve the requests sent from that form.
 */
export class LegalController {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
    private readonly userService: UserService,
    private readonly tokenService: TokenService,
    private readonly config: LegalConfig | null,
  ) {}

  privacyPolicy = (_req: Request, res: Response): void => {
    if (!this.config) {
      sendHtml(res, 503, renderUnavailablePage());
      return;
    }
    sendHtml(res, 200, renderPrivacyPolicy(this.config));
  };

  deletionForm = (_req: Request, res: Response): void => {
    if (!this.config) {
      sendHtml(res, 503, renderUnavailablePage());
      return;
    }
    sendHtml(res, 200, renderDeletionRequestPage(this.config));
  };

  submitDeletionRequest = async (req: Request, res: Response): Promise<void> => {
    const config = this.config;
    if (!config) {
      sendHtml(res, 503, renderUnavailablePage());
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const parsed = deletionFormSchema.safeParse(body);
    if (!parsed.success) {
      sendHtml(
        res,
        400,
        renderDeletionRequestPage(config, {
          email: typeof body.email === 'string' ? body.email : '',
          reason: typeof body.reason === 'string' ? body.reason : '',
          error: 'Ingresa el correo de tu cuenta.',
        }),
      );
      return;
    }

    const { email, reason, website } = parsed.data;
    // Bots fill the hidden field; answer as usual without storing anything.
    if (website && website.trim()) {
      sendHtml(res, 200, renderDeletionRequestReceived(config));
      return;
    }

    const pending = await this.prisma.accountDeletionRequest.findFirst({
      where: { email, status: 'PENDING' },
      select: { id: true },
    });
    if (!pending) {
      const userId = await this.userService.findActiveUserIdByEmail(email);
      const created = await this.prisma.accountDeletionRequest.create({
        data: { email, reason, userId },
        select: { id: true },
      });
      this.logger.info(
        { requestId: created.id, matchedAccount: userId !== null },
        'Account deletion request received',
      );
    }

    // Same answer whether or not the email has an account, so the form does
    // not reveal who is registered.
    sendHtml(res, 200, renderDeletionRequestReceived(config));
  };

  listRequests = async (req: Request, res: Response): Promise<void> => {
    const { status, limit } = listQuerySchema.parse(req.query ?? {});
    const requests = await this.prisma.accountDeletionRequest.findMany({
      where: { status },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    res.status(200).json({ data: requests });
  };

  /**
   * Completing a request erases the account it refers to (looked up again by
   * email when the form did not match one) and emits `auth.user.deleted`, so
   * the other services forget the user too.
   */
  resolveRequest = async (req: Request, res: Response): Promise<void> => {
    const admin = requireAdmin(req);
    const requestId = requestIdSchema.parse(req.params.requestId);
    const { status } = resolveBodySchema.parse(req.body ?? {});

    const resolved = await this.prisma.$transaction(
      async tx => {
        const request = await tx.accountDeletionRequest.findUnique({ where: { id: requestId } });
        if (!request) {
          throw new HttpError(404, {
            title: 'Deletion request not found',
            detail: 'Account deletion request does not exist',
          });
        }
        if (request.status !== 'PENDING') {
          throw new HttpError(409, {
            title: 'Deletion request already resolved',
            detail: `The request is already ${request.status}`,
          });
        }

        let erasedUserId: number | null = null;
        if (status === 'COMPLETED') {
          const userId =
            request.userId ?? (await this.userService.findActiveUserIdByEmail(request.email, tx));
          if (userId !== null) {
            const deletedAt = await this.userService.deleteAccountAsAdmin(userId, tx);
            if (deletedAt) {
              await this.tokenService.revokeAllForUser(userId, tx);
              await tx.passwordResetToken.deleteMany({ where: { userId } });
              await persistOutboxEvent(
                tx,
                createOutboxEvent<Prisma.InputJsonValue>(
                  AUTH_EVENT_TYPES.USER_DELETED,
                  String(userId),
                  { userId, deletedAt: deletedAt.toISOString() },
                ),
              );
              erasedUserId = userId;
            }
          }
        }

        const updated = await tx.accountDeletionRequest.update({
          where: { id: requestId },
          data: {
            status: status as AccountDeletionRequestStatus,
            resolvedAt: new Date(),
            resolvedById: admin.id,
          },
        });
        return { updated, erasedUserId };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );

    this.logger.info(
      { requestId, status, erasedUserId: resolved.erasedUserId, adminId: admin.id },
      'Account deletion request resolved',
    );
    res.status(200).json({ data: resolved.updated, erasedUserId: resolved.erasedUserId });
  };
}
