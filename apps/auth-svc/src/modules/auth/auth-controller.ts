import type { Request, Response } from 'express';
import { Prisma, PrismaClient, RoleName } from '@prisma/client';
import type { Logger } from 'pino';
import { z } from 'zod';

import { AUTH_EVENT_TYPES, createOutboxEvent, HttpError } from '@apipedidos/shared';

import type { TokenPair } from './token-service';
import { PasswordResetService } from './password-reset-service';
import { TokenService } from './token-service';
import { UserService, type UserProfile } from '../users/user-service';

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  phone: z.string().min(5).max(20).optional().nullable(),
  role: z.nativeEnum(RoleName).optional()
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8)
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10)
});

const passwordResetRequestSchema = z.object({
  email: z.string().email()
});

const passwordResetConfirmSchema = z.object({
  token: z.string().min(10),
  newPassword: z.string().min(8)
});

const introspectSchema = z.object({
  token: z.string().min(10)
});

const toResponseUser = (profile: UserProfile) => ({
  id: profile.id,
  email: profile.email,
  phone: profile.phone,
  isActive: profile.isActive,
  roles: profile.roles,
  permissions: profile.permissions
});

const persistOutboxEvent = (tx: Prisma.TransactionClient, event: ReturnType<typeof createOutboxEvent>) =>
  tx.outboxEvent.create({
    data: {
      id: event.id,
      aggregateId: event.aggregateId,
      type: event.type,
      payload: event.payload,
      status: event.status,
      createdAt: event.createdAt,
      processedAt: event.processedAt,
      retries: event.retries,
      error: null
    }
  });

interface TokenContext {
  ip?: string | null;
  userAgent?: string | null;
}

const buildTokenContext = (req: Request): TokenContext => ({
  ip: req.ip,
  userAgent: req.get('user-agent')
});

export class AuthController {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
    private readonly userService: UserService,
    private readonly tokenService: TokenService,
    private readonly passwordResetService: PasswordResetService
  ) {}

  register = async (req: Request, res: Response) => {
    const body = registerSchema.parse(req.body);

    const user = await this.prisma.$transaction(async tx => {
      const profile = await this.userService.registerUser(body, tx);
      const event = createOutboxEvent(AUTH_EVENT_TYPES.USER_REGISTERED, profile.id, {
        userId: profile.id,
        email: profile.email,
        roles: profile.roles
      });

      await persistOutboxEvent(tx, event);
      return profile;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });

    const tokens = await this.issueTokens(user, buildTokenContext(req));

    res.status(201).json({
      user: toResponseUser(user),
      tokens
    });
  };

  login = async (req: Request, res: Response) => {
    const body = loginSchema.parse(req.body);
    const user = await this.userService.verifyCredentials(body.email, body.password);
    const tokens = await this.issueTokens(user, buildTokenContext(req));

    res.status(200).json({
      user: toResponseUser(user),
      tokens
    });
  };

  refresh = async (req: Request, res: Response) => {
    const { refreshToken } = refreshSchema.parse(req.body);
    const tokens = await this.tokenService.refresh(refreshToken, buildTokenContext(req));
    res.status(200).json(tokens);
  };

  logout = async (req: Request, res: Response) => {
    const { refreshToken } = refreshSchema.parse(req.body);
    await this.tokenService.revoke(refreshToken);
    res.status(204).send();
  };

  requestPasswordReset = async (req: Request, res: Response) => {
    const { email } = passwordResetRequestSchema.parse(req.body);
    await this.passwordResetService.requestReset(email);
    res.status(202).json({ status: 'accepted' });
  };

  confirmPasswordReset = async (req: Request, res: Response) => {
    const { token, newPassword } = passwordResetConfirmSchema.parse(req.body);
    await this.passwordResetService.confirmReset(token, newPassword);
    res.status(204).send();
  };

  me = async (req: Request, res: Response) => {
    const currentUserId = req.user?.id;

    if (!currentUserId) {
      throw new HttpError(401, {
        title: 'Unauthorized',
        detail: 'User session not found'
      });
    }

    const user = await this.userService.getUserProfileById(currentUserId);

    if (!user) {
      throw new HttpError(404, {
        title: 'User not found',
        detail: 'User no longer exists'
      });
    }

    res.status(200).json(toResponseUser(user));
  };

  introspect = async (req: Request, res: Response) => {
    const { token } = introspectSchema.parse(req.body);
    const result = await this.tokenService.verifyAccessToken(token);

    if (!result.active || !result.payload) {
      res.status(200).json({ active: false });
      return;
    }

    const { payload } = result;

    res.status(200).json({
      active: true,
      sub: payload.sub,
      roles: payload.roles ?? (payload.role ? [payload.role] : []),
      perms: payload.perms ?? [],
      exp: payload.exp,
      email: payload.email
    });
  };

  private issueTokens(user: UserProfile, ctx: TokenContext): Promise<TokenPair> {
    return this.tokenService.issueTokens(user, ctx);
  }
}
