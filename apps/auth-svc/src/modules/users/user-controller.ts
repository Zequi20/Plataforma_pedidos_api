import { Prisma } from '#prisma/client';
import type { PrismaClient } from '#prisma/client';
import type { Request, Response } from 'express';
import { z } from 'zod';

import type { TokenService } from '../auth/token-service';
import type { UserProfile, UserService } from './user-service';

const userIdSchema = z.coerce.number().int().positive();
const listQuerySchema = z.object({
  userId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.coerce.number().int().positive().optional()
});

type ResponseUser = Pick<
  UserProfile,
  'id' | 'email' | 'phone' | 'isActive' | 'roles' | 'permissions' | 'merchantId' | 'courierId'
>;

const toResponseUser = (profile: UserProfile): ResponseUser => ({
  id: profile.id,
  email: profile.email,
  phone: profile.phone,
  isActive: profile.isActive,
  merchantId: profile.merchantId ?? undefined,
  courierId: profile.courierId ?? undefined,
  roles: profile.roles,
  permissions: profile.permissions
});

export class UserController {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly userService: UserService,
    private readonly tokenService: TokenService
  ) {}

  list = async (req: Request, res: Response): Promise<void> => {
    const query = listQuerySchema.parse(req.query);
    const users = await this.userService.listUsers({
      userId: query.userId,
      limit: query.limit,
      cursor: query.cursor
    });

    res.status(200).json({
      data: users.map(toResponseUser),
      cursor: query.userId ? null : (users.length > 0 ? users[users.length - 1].id : null)
    });
  };

  remove = async (req: Request, res: Response): Promise<void> => {
    const userId = userIdSchema.parse(req.params.userId);

    await this.prisma.$transaction(async tx => {
      await this.userService.deactivateUser(userId, tx);
      await this.tokenService.revokeAllForUser(userId, tx);
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });

    res.status(204).send();
  };

  reactivate = async (req: Request, res: Response): Promise<void> => {
    const userId = userIdSchema.parse(req.params.userId);

    await this.userService.activateUser(userId);

    res.status(204).send();
  };
}
