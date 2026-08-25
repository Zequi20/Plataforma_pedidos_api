import { Prisma } from '#prisma/client';
import type { PrismaClient } from '#prisma/client';
import type { Request, Response } from 'express';
import { z } from 'zod';

import type { TokenService } from '../auth/token-service';
import type { UserService } from './user-service';
import { parseUserExpand, presentUser } from './user-presenter';

const userIdSchema = z.coerce.number().int().positive();
const listQuerySchema = z.object({
  userId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.coerce.number().int().positive().optional(),
});

const updateSchema = z
  .object({
    email: z.string().email().optional(),
    nickname: z.string().min(1).max(255).optional().nullable(),
    phone: z.string().min(5).max(20).optional().nullable(),
    merchantId: z.coerce.number().int().positive().optional().nullable(),
  })
  .refine(data => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

const updatePasswordSchema = z.object({
  newPassword: z.string().min(8),
});

export class UserController {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly userService: UserService,
    private readonly tokenService: TokenService,
  ) {}

  list = async (req: Request, res: Response): Promise<void> => {
    const query = listQuerySchema.parse(req.query);
    const expand = parseUserExpand(req.query.expand);
    const users = await this.userService.listUsers({
      userId: query.userId,
      limit: query.limit,
      cursor: query.cursor,
    });

    res.status(200).json({
      data: users.map(user => presentUser(user, expand)),
      cursor: query.userId ? null : users.length > 0 ? users[users.length - 1].id : null,
    });
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const userId = userIdSchema.parse(req.params.userId);
    const body = updateSchema.parse(req.body);
    const expand = parseUserExpand(req.query.expand);
    const updated = await this.prisma.$transaction(
      tx =>
        this.userService.updateUser(
          userId,
          {
            email: body.email,
            nickname: body.nickname,
            phone: body.phone,
            merchantId: body.merchantId,
          },
          tx,
        ),
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );

    res.status(200).json(presentUser(updated, expand));
  };

  updatePassword = async (req: Request, res: Response): Promise<void> => {
    const userId = userIdSchema.parse(req.params.userId);
    const { newPassword } = updatePasswordSchema.parse(req.body);

    await this.prisma.$transaction(
      async tx => {
        await this.userService.updatePassword(userId, newPassword, tx);
        await this.tokenService.revokeAllForUser(userId, tx);
        await tx.passwordResetToken.updateMany({
          where: { userId, usedAt: null },
          data: { usedAt: new Date() },
        });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );

    res.status(204).send();
  };

  remove = async (req: Request, res: Response): Promise<void> => {
    const userId = userIdSchema.parse(req.params.userId);

    await this.prisma.$transaction(
      async tx => {
        await this.userService.deactivateUser(userId, tx);
        await this.tokenService.revokeAllForUser(userId, tx);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );

    res.status(204).send();
  };

  reactivate = async (req: Request, res: Response): Promise<void> => {
    const userId = userIdSchema.parse(req.params.userId);

    await this.userService.activateUser(userId);

    res.status(204).send();
  };
}
