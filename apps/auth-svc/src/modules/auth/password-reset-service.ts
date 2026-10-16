import type { PasswordResetToken, PrismaClient } from '#prisma/client';
import bcrypt from 'bcrypt';
import { createHash, randomInt, randomUUID, timingSafeEqual } from 'crypto';
import type { Logger } from 'pino';

import { AUTH_EVENT_TYPES, createOutboxEvent, HttpError } from '@apipedidos/shared';

import type { TokenService } from './token-service';

const RESET_TTL_MS = 30 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;

export type PasswordResetConfirmation =
  | { token: string; newPassword: string }
  | { email: string; code: string; newPassword: string };

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

// The user id salts the hash so equal codes of different users never share a digest.
const hashResetCode = (userId: number, code: string): string => sha256(`${userId}:${code}`);

const generateResetCode = (): string => randomInt(0, 1_000_000).toString().padStart(6, '0');

const expiredResetError = (): HttpError =>
  new HttpError(400, {
    title: 'Invalid token',
    detail: 'Password reset token is invalid or expired',
  });

export class PasswordResetService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
    private readonly tokenService: TokenService,
  ) {}

  async requestReset(email: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });

    if (!user || !user.isActive) {
      return;
    }

    // The legacy token still fills the required tokenHash, but it is no longer sent anywhere:
    // the app confirms with the emailed code, and events must not carry reusable credentials.
    const rawToken = randomUUID();
    const code = generateResetCode();
    const expiresAt = new Date(Date.now() + RESET_TTL_MS);

    await this.prisma.$transaction(async tx => {
      // Only the latest code is valid; older requests stop working.
      await tx.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      });

      await tx.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: sha256(rawToken),
          codeHash: hashResetCode(user.id, code),
          expiresAt,
        },
      });

      const event = createOutboxEvent(AUTH_EVENT_TYPES.PASSWORD_RESET_REQUESTED, String(user.id), {
        userId: user.id,
        email: user.email,
        resetCode: code,
        expiresAt: expiresAt.toISOString(),
      });

      await tx.outboxEvent.create({
        data: {
          aggregateId: String(event.aggregateId),
          type: event.type,
          payload: event.payload,
          status: event.status,
          createdAt: new Date(event.createdAt),
          processedAt: event.processedAt ? new Date(event.processedAt) : null,
          retries: event.retries,
          error: null,
        },
      });
    });
  }

  async confirmReset(input: PasswordResetConfirmation): Promise<void> {
    const record =
      'token' in input
        ? await this.findValidTokenRecord(input.token)
        : await this.consumeCodeAttempt(input.email, input.code);

    const passwordHash = await bcrypt.hash(input.newPassword, 12);

    await this.prisma.$transaction(async tx => {
      const claimed = await tx.passwordResetToken.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (claimed.count === 0) {
        throw expiredResetError();
      }

      await tx.user.update({
        where: { id: record.userId },
        data: { passwordHash },
      });

      await this.tokenService.revokeAllForUser(record.userId, tx);
    });
  }

  private async findValidTokenRecord(token: string): Promise<PasswordResetToken> {
    const existing = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: sha256(token) },
    });

    if (!existing || existing.usedAt || existing.expiresAt.getTime() < Date.now()) {
      throw expiredResetError();
    }

    return existing;
  }

  private async consumeCodeAttempt(email: string, code: string): Promise<PasswordResetToken> {
    const expiredCodeError = new HttpError(400, {
      title: 'Code expired',
      detail: 'The reset code is expired or was replaced, request a new one',
    });

    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user) {
      throw expiredCodeError;
    }

    const record = await this.prisma.passwordResetToken.findFirst({
      where: {
        userId: user.id,
        usedAt: null,
        codeHash: { not: null },
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!record?.codeHash) {
      throw expiredCodeError;
    }

    // Count the attempt atomically before comparing so parallel guesses cannot exceed the cap.
    const attempt = await this.prisma.passwordResetToken.updateMany({
      where: { id: record.id, attempts: { lt: MAX_CODE_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (attempt.count === 0) {
      this.logger.warn({ userId: user.id }, 'Password reset code locked after too many attempts');
      throw expiredCodeError;
    }

    const expected = Buffer.from(record.codeHash, 'hex');
    const received = Buffer.from(hashResetCode(user.id, code), 'hex');
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
      throw new HttpError(400, {
        title: 'Invalid code',
        detail: 'The reset code is incorrect',
      });
    }

    return record;
  }
}
