import type { Express } from 'express';
import { Router } from 'express';
import { Prisma, PrismaClient, Role } from '@prisma/client';
import bcrypt from 'bcrypt';
import { createHash, randomUUID } from 'crypto';
import type { Logger } from 'pino';
import { z } from 'zod';

import { AUTH_EVENT_TYPES, HttpError, createOutboxEvent, type AuthenticatedUser } from '@apipedidos/shared';

import { authenticate } from '../middleware/authenticate';
import { TokenService } from '../modules/auth/token-service';
import { UserService } from '../modules/users/user-service';

interface AuthDependencies {
  logger: Logger;
  prisma: PrismaClient;
}

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  role: z.nativeEnum(Role).default(Role.CUSTOMER)
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8)
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1)
});

const passwordResetRequestSchema = z.object({
  email: z.string().email()
});

const passwordResetSchema = z.object({
  token: z.string().min(10),
  password: z.string().min(8)
});

export const registerAuthRoutes = (app: Express, deps: AuthDependencies) => {
  const router = Router();
  const userService = new UserService(deps.prisma, deps.logger);
  const tokenService = new TokenService(deps.prisma, deps.logger);

  router.post('/auth/register', async (req, res) => {
    const body = registerSchema.parse(req.body);

    const newUser = await deps.prisma.$transaction(async tx => {
      const user = await userService.registerUser(body, tx);
      const outbox = createOutboxEvent(AUTH_EVENT_TYPES.USER_REGISTERED, user.id, {
        userId: user.id,
        email: user.email,
        role: user.role
      });

      await tx.outboxEvent.create({
        data: {
          id: outbox.id,
          aggregateId: outbox.aggregateId,
          eventType: outbox.eventType,
          payload: outbox.payload,
          status: outbox.status,
          occurredAt: outbox.occurredAt,
          processedAt: outbox.processedAt,
          retries: outbox.retries
        }
      });

      return user;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });

    const tokens = await tokenService.issueTokens(newUser, {
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.status(201).json({
      user: {
        id: newUser.id,
        email: newUser.email,
        role: newUser.role,
        permissions: newUser.permissions
      },
      tokens
    });
  });

  router.post('/auth/login', async (req, res) => {
    const body = loginSchema.parse(req.body);
    const user = await userService.verifyCredentials(body.email, body.password);
    const tokens = await tokenService.issueTokens(user, {
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.status(200).json({
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        permissions: user.permissions
      },
      tokens
    });
  });

  router.post('/auth/refresh', async (req, res) => {
    const { refreshToken } = refreshSchema.parse(req.body);
    const tokens = await tokenService.refresh(refreshToken, {
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.status(200).json(tokens);
  });

  router.post('/auth/logout', async (req, res) => {
    const { refreshToken } = refreshSchema.parse(req.body);
    await tokenService.revoke(refreshToken);
    res.status(204).send();
  });

  router.post('/auth/password/reset-request', async (req, res) => {
    const { email } = passwordResetRequestSchema.parse(req.body);
    const user = await deps.prisma.user.findUnique({ where: { email: email.toLowerCase() } });

    if (!user) {
      res.status(202).json({ status: 'accepted' });
      return;
    }

    const rawToken = randomUUID();
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

    await deps.prisma.$transaction(async tx => {
      await tx.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt
        }
      });

      const outbox = createOutboxEvent(AUTH_EVENT_TYPES.PASSWORD_RESET_REQUESTED, user.id, {
        userId: user.id,
        email: user.email,
        resetToken: rawToken,
        expiresAt: expiresAt.toISOString()
      });

      await tx.outboxEvent.create({
        data: {
          id: outbox.id,
          aggregateId: outbox.aggregateId,
          eventType: outbox.eventType,
          payload: outbox.payload,
          status: outbox.status,
          occurredAt: outbox.occurredAt,
          processedAt: outbox.processedAt,
          retries: outbox.retries
        }
      });
    });

    res.status(202).json({ status: 'accepted' });
  });

  router.post('/auth/password/reset', async (req, res) => {
    const { token, password } = passwordResetSchema.parse(req.body);
    const tokenHash = createHash('sha256').update(token).digest('hex');

    const existing = await deps.prisma.passwordResetToken.findUnique({
      where: { tokenHash }
    });

    if (!existing || existing.usedAt || existing.expiresAt.getTime() < Date.now()) {
      throw new HttpError(400, {
        title: 'Invalid token',
        detail: 'Password reset token is invalid or expired'
      });
    }

    await deps.prisma.$transaction(async tx => {
      await tx.passwordResetToken.update({
        where: { id: existing.id },
        data: {
          usedAt: new Date()
        }
      });

      const passwordHash = await bcrypt.hash(password, 12);
      await tx.user.update({
        where: { id: existing.userId },
        data: { passwordHash }
      });

      await tx.refreshToken.updateMany({
        where: {
          userId: existing.userId,
          revokedAt: null
        },
        data: {
          revokedAt: new Date()
        }
      });
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });

    res.status(204).send();
  });

  router.get('/auth/me', authenticate, async (req, res) => {
    const currentUser = req.user as AuthenticatedUser | undefined;
    if (!currentUser) {
      throw new HttpError(401, {
        title: 'Unauthorized',
        detail: 'User session not found'
      });
    }

    const user = await userService.getUserById(currentUser.id);
    if (!user) {
      throw new HttpError(404, {
        title: 'User not found',
        detail: 'User no longer exists'
      });
    }

    res.status(200).json({
      id: user.id,
      email: user.email,
      role: user.role,
      permissions: user.permissions
    });
  });

  app.use('/api/v1', router);
};
