import { Prisma } from '#prisma/client';
import type { PrismaClient, RefreshToken } from '#prisma/client';
import type { RoleName } from '@apipedidos/shared';
import bcrypt from 'bcrypt';
import { randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import type { Logger } from 'pino';

import { HttpError, listPermissionsForRoles, type Permission } from '@apipedidos/shared';

import { env } from '../../env';
import type { UserProfile } from '../users/user-service';

interface TokenContext {
  ip?: string | null;
  userAgent?: string | null;
}

interface RefreshPayload {
  sub: number | string;
  jti: string;
  roles: RoleName[];
  [claim: string]: unknown;
}

interface AccessPayload {
  sub: number | string;
  roles: RoleName[];
  perms: Permission[];
  email?: string;
  merchantId?: number | null;
  courierId?: number | null;
  role?: RoleName;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  iat?: number;
  [claim: string]: unknown;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

type TransactionClient = PrismaClient | Prisma.TransactionClient;

export class TokenService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
  ) {}

  private createAccessToken(user: UserProfile): string {
    const payload: AccessPayload = {
      sub: user.id,
      roles: user.roles,
      perms: user.permissions,
      email: user.email,
      merchantId: user.merchantId ?? null,
      courierId: user.courierId ?? null,
    };

    if (user.roles.length > 0) {
      payload.role = user.roles[0];
    }

    return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
      expiresIn: `${env.ACCESS_TOKEN_TTL_MINUTES}m`,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    });
  }

  private async persistRefreshToken(
    client: TransactionClient,
    user: UserProfile,
    token: string,
    tokenId: string,
    ctx: TokenContext,
  ): Promise<RefreshToken> {
    const tokenHash = await bcrypt.hash(token, 12);
    const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

    return client.refreshToken.create({
      data: {
        userId: user.id,
        tokenId,
        tokenHash,
        expiresAt,
        ipAddress: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
      },
    });
  }

  private async createRefreshToken(
    client: TransactionClient,
    user: UserProfile,
    ctx: TokenContext,
  ): Promise<{ token: string; recordId: number; tokenId: string }> {
    const tokenId = randomUUID();
    const token = jwt.sign(
      {
        sub: user.id,
        jti: tokenId,
        roles: user.roles,
      },
      env.JWT_REFRESH_SECRET,
      {
        expiresIn: `${env.REFRESH_TOKEN_TTL_DAYS}d`,
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
      },
    );

    const record = await this.persistRefreshToken(client, user, token, tokenId, ctx);
    return { token, recordId: record.id, tokenId };
  }

  async issueTokens(user: UserProfile, ctx: TokenContext = {}): Promise<TokenPair> {
    const accessToken = this.createAccessToken(user);
    const { token: refreshToken } = await this.createRefreshToken(this.prisma, user, ctx);
    return { accessToken, refreshToken };
  }

  async refresh(refreshToken: string, ctx: TokenContext = {}): Promise<TokenPair> {
    let payload: RefreshPayload;

    try {
      payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET) as RefreshPayload;
      if (typeof payload.sub === 'string') {
        const parsed = Number.parseInt(payload.sub, 10);
        if (Number.isNaN(parsed)) {
          throw new Error('Invalid subject');
        }
        payload.sub = parsed;
      }
    } catch (error) {
      this.logger.warn({ error }, 'Invalid refresh token');
      throw new HttpError(401, {
        title: 'Invalid token',
        detail: 'The provided refresh token is invalid',
      });
    }

    const persisted = await this.prisma.refreshToken.findUnique({
      where: { tokenId: payload.jti },
    });
    const subject = Number(payload.sub);

    if (!persisted) {
      await this.revokeAllForUser(subject);
      throw new HttpError(401, {
        title: 'Refresh token not found',
        detail: 'The provided refresh token was already used or revoked',
      });
    }

    const match = await bcrypt.compare(refreshToken, persisted.tokenHash);

    if (!match || persisted.isRevoked) {
      await this.handleRefreshTokenReuse(persisted.userId, payload.jti);
      throw new HttpError(401, {
        title: 'Refresh token revoked',
        detail: 'The provided refresh token has been revoked',
      });
    }

    if (persisted.expiresAt.getTime() < Date.now()) {
      await this.markTokenRevoked(persisted.id);
      throw new HttpError(401, {
        title: 'Refresh token expired',
        detail: 'The refresh token has expired',
      });
    }

    return this.prisma.$transaction(
      async tx => {
        const userRecord = await tx.user.findUnique({
          where: { id: persisted.userId },
          include: {
            roles: {
              include: { role: true },
            },
            merchantMemberships: true,
            courierProfile: true,
          },
        });

        if (!userRecord || !userRecord.isActive) {
          await this.revokeAllForUser(persisted.userId, tx);
          throw new HttpError(403, {
            title: 'Account disabled',
            detail: 'User account is inactive',
          });
        }

        const roles = userRecord.roles.map(entry => entry.role.name);
        const permissions = listPermissionsForRoles(roles);
        const merchantId = userRecord.merchantMemberships[0]?.merchantId ?? null;
        const courierId = roles.includes('COURIER')
          ? (userRecord.courierProfile?.id ?? null)
          : null;
        const user: UserProfile = {
          id: userRecord.id,
          email: userRecord.email,
          nickname: userRecord.nickname,
          phone: userRecord.phone,
          isActive: userRecord.isActive,
          merchantId: merchantId ?? null,
          courierId,
          roles,
          permissions,
          createdAt: userRecord.createdAt,
          updatedAt: userRecord.updatedAt,
        };

        const accessToken = this.createAccessToken(user);
        const { token: nextRefresh, recordId } = await this.createRefreshToken(tx, user, ctx);

        await tx.refreshToken.update({
          where: { id: persisted.id },
          data: {
            isRevoked: true,
            revokedAt: new Date(),
            replacedById: recordId,
          },
        });

        return {
          accessToken,
          refreshToken: nextRefresh,
        } satisfies TokenPair;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );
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
      where: { tokenId: payload.jti },
      data: {
        isRevoked: true,
        revokedAt: new Date(),
      },
    });
  }

  async revokeAllForUser(userId: number, client?: TransactionClient): Promise<void> {
    const db = client ?? this.prisma;
    await db.refreshToken.updateMany({
      where: {
        userId,
        isRevoked: false,
      },
      data: {
        isRevoked: true,
        revokedAt: new Date(),
      },
    });
  }

  async verifyAccessToken(token: string): Promise<{ active: boolean; payload?: AccessPayload }> {
    try {
      const payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessPayload;
      if (typeof payload.sub === 'string') {
        const parsed = Number.parseInt(payload.sub, 10);
        if (Number.isNaN(parsed)) {
          throw new Error('Invalid subject');
        }
        payload.sub = parsed;
      }

      const userRecord = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        include: {
          roles: {
            include: { role: true },
            orderBy: { assignedAt: 'asc' },
          },
          merchantMemberships: true,
          courierProfile: true,
        },
      });

      if (!userRecord?.isActive) {
        return { active: false };
      }

      const roles = userRecord.roles.map(entry => entry.role.name);
      const merchantId = userRecord.merchantMemberships[0]?.merchantId ?? null;
      const courierId = roles.includes('COURIER') ? (userRecord.courierProfile?.id ?? null) : null;

      return {
        active: true,
        payload: {
          ...payload,
          sub: userRecord.id,
          roles,
          perms: listPermissionsForRoles(roles),
          email: userRecord.email,
          merchantId,
          courierId,
          role: roles[0],
        },
      };
    } catch (error) {
      this.logger.debug({ error }, 'Failed to verify access token');
      return { active: false };
    }
  }

  private async markTokenRevoked(id: number): Promise<void> {
    await this.prisma.refreshToken.update({
      where: { id },
      data: {
        isRevoked: true,
        revokedAt: new Date(),
      },
    });
  }

  private async handleRefreshTokenReuse(userId: number, tokenId: string): Promise<void> {
    this.logger.warn({ userId, tokenId }, 'Detected refresh token reuse');
    await this.revokeAllForUser(userId);
  }
}
