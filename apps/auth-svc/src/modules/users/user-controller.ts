import { Prisma } from '#prisma/client';
import type { PrismaClient } from '#prisma/client';
import type { Request, Response } from 'express';
import { z } from 'zod';

import type { TokenService } from '../auth/token-service';
import type { UserService } from './user-service';

const userIdSchema = z.coerce.number().int().positive();

export class UserController {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly userService: UserService,
    private readonly tokenService: TokenService
  ) {}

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
}
