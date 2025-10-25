import { Prisma, PrismaClient, Role, User } from '@prisma/client';
import bcrypt from 'bcrypt';
import { randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import type { Logger } from 'pino';

import { HttpError } from '@apipedidos/shared';

import { env } from '../../env';

interface TokenContext {
  ip?: string | null;
  userAgent?: string | null;
}

interface RefreshPayload extends jwt.JwtPayload {
  sub: string;
  jti: string;
  role: Role;
}

interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

type TransactionClient = PrismaClient | Prisma.TransactionClient;

export class TokenService {
  constructor(private readonly prisma: PrismaClient, private readonly logger: Logger) {}

  private createAccessToken(user: User): string {
    return jwt.sign(
      {
        sub: user.id,
        role: user.role,
        permissions: user.permissions
      },
      env.JWT_ACCESS_SECRET,
      {
        expiresIn: `${env.ACCESS_TOKEN_TTL_MINUTES}m`,
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE
      }
    );
  }

  private async persistRefreshToken(
    client: TransactionClient,
    user: User,
    token: string,
    jti: string,
    ctx: TokenContext
  ) {
    const tokenHash = await bcrypt.hash(token, 12);
    const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

    return client.refreshToken.create({
      data: {
        userId: user.id,
        jti,
        tokenHash,
        expiresAt,
        ipAddress: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null
      }
    });
  }

  private async createRefreshToken(
    client: TransactionClient,
    user: User,
    ctx: TokenContext
  ): Promise<{ token: string; recordId: string }> {
    const jti = randomUUID();
    const token = jwt.sign(
      {
        sub: user.id,
        jti,
        role: user.role
      },
      env.JWT_REFRESH_SECRET,
      {
        expiresIn: `${env.REFRESH_TOKEN_TTL_DAYS}d`,
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE
      }
    );

    const record = await this.persistRefreshToken(client, user, token, jti, ctx);
    return { token, recordId: record.id };
  }

  async issueTokens(user: User, ctx: TokenContext = {}): Promise<TokenPair> {
    const accessToken = this.createAccessToken(user);
    const { token: refreshToken } = await this.createRefreshToken(this.prisma, user, ctx);
    return { accessToken, refreshToken };
  }

  async refresh(refreshToken: string, ctx: TokenContext = {}): Promise<TokenPair> {
    let payload: RefreshPayload;

    try {
      payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET) as RefreshPayload;
    } catch (error) {
      this.logger.warn({ error }, 'Invalid refresh token');
      throw new HttpError(401, {
        title: 'Invalid token',
        detail: 'The provided refresh token is invalid'
      });
    }

    const persisted = await this.prisma.refreshToken.findUnique({ where: { jti: payload.jti } });

    if (!persisted) {
      await this.revokeAllForUser(payload.sub);
      throw new HttpError(401, {
        title: 'Refresh token not found',
        detail: 'The provided refresh token was already used or revoked'
      });
    }

    const match = await bcrypt.compare(refreshToken, persisted.tokenHash);

    if (!match || persisted.revokedAt) {
      await this.revokeAllForUser(persisted.userId);
      throw new HttpError(401, {
        title: 'Refresh token revoked',
        detail: 'The provided refresh token has been revoked'
      });
    }

    if (persisted.expiresAt.getTime() < Date.now()) {
      throw new HttpError(401, {
        title: 'Refresh token expired',
        detail: 'The refresh token has expired'
      });
    }

    return this.prisma.$transaction(async tx => {
      const user = await tx.user.findUnique({ where: { id: persisted.userId } });
      if (!user) {
        throw new HttpError(404, {
          title: 'User not found',
          detail: 'The user associated with this token no longer exists'
        });
      }

      const accessToken = this.createAccessToken(user);
      const { token: nextRefresh, recordId } = await this.createRefreshToken(tx, user, ctx);

      await tx.refreshToken.update({
        where: { id: persisted.id },
        data: {
          revokedAt: new Date(),
          replacedById: recordId
        }
      });

      return {
        accessToken,
        refreshToken: nextRefresh
      };
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });
  }

  async revoke(refreshToken: string): Promise<void> {
    let payload: RefreshPayload;
    try {
      payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET) as RefreshPayload;
    } catch (error) {
      this.logger.warn({ error }, 'Attempt to revoke invalid refresh token');
      return;
    }

    await this.prisma.refreshToken.updateMany({
      where: { jti: payload.jti },
      data: {
        revokedAt: new Date()
      }
    });
  }

  private async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null
      },
      data: {
        revokedAt: new Date()
      }
    });
  }
}
