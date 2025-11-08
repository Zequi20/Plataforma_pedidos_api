import type { PrismaClient } from '#prisma/client';
import bcrypt from 'bcrypt';
import { createHash, randomUUID } from 'crypto';
import type { Logger } from 'pino';

import { AUTH_EVENT_TYPES, createOutboxEvent, HttpError } from '@apipedidos/shared';

import type { TokenService } from './token-service';

export class PasswordResetService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
    private readonly tokenService: TokenService
  ) {}

  async requestReset(email: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });

    if (!user) {
      return;
    }

    const rawToken = randomUUID();
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

    await this.prisma.$transaction(async tx => {
      await tx.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt
        }
      });

      const event = createOutboxEvent(
        AUTH_EVENT_TYPES.PASSWORD_RESET_REQUESTED,
        String(user.id),
        {
          userId: user.id,
          email: user.email,
          resetToken: rawToken,
          expiresAt: expiresAt.toISOString()
        }
      );

      await tx.outboxEvent.create({
        data: {
          aggregateId: String(event.aggregateId),
          type: event.type,
          payload: event.payload,
          status: event.status,
          createdAt: new Date(event.createdAt),
          processedAt: event.processedAt ? new Date(event.processedAt) : null,
          retries: event.retries,
          error: null
        }
      });
    });
  }

  async confirmReset(token: string, newPassword: string): Promise<void> {
    const tokenHash = createHash('sha256').update(token).digest('hex');

    const existing = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      include: {
        user: true
      }
    });

    if (!existing || existing.usedAt || existing.expiresAt.getTime() < Date.now()) {
      throw new HttpError(400, {
        title: 'Invalid token',
        detail: 'Password reset token is invalid or expired'
      });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);

    await this.prisma.$transaction(async tx => {
      await tx.passwordResetToken.update({
        where: { id: existing.id },
        data: {
          usedAt: new Date()
        }
      });

      await tx.user.update({
        where: { id: existing.userId },
        data: {
          passwordHash
        }
      });

      await this.tokenService.revokeAllForUser(existing.userId, tx);
    });
  }
}
