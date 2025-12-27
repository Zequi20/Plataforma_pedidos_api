import type { Request, Response } from 'express';
import { RoleName } from '#prisma/client';
import { z } from 'zod';

import type { RoleService } from './role-service';

const assignSchema = z.object({
  userId: z.coerce.number().int().positive(),
  role: z.nativeEnum(RoleName)
});

export class RoleController {
  constructor(private readonly roleService: RoleService) {}

  list = async (_req: Request, res: Response): Promise<void> => {
    const roles = await this.roleService.listRoles();
    res.status(200).json(
      roles.map(role => ({
        id: role.id,
        name: role.name,
        createdAt: role.createdAt,
        updatedAt: role.updatedAt
      }))
    );
  };

  assign = async (req: Request, res: Response): Promise<void> => {
    const body = assignSchema.parse(req.body);
    const actorId = req.user?.id;
    const result = await this.roleService.assignRole(body.userId, body.role, actorId);

    res.status(result.changed ? 200 : 202).json({
      user: {
        id: result.user.id,
        email: result.user.email,
        roles: result.user.roles,
        permissions: result.user.permissions
      },
      changed: result.changed
    });
  };

  remove = async (req: Request, res: Response): Promise<void> => {
    const body = assignSchema.parse(req.body);
    const actorId = req.user?.id;
    const result = await this.roleService.removeRole(body.userId, body.role, actorId);

    res.status(result.changed ? 200 : 202).json({
      user: {
        id: result.user.id,
        email: result.user.email,
        roles: result.user.roles,
        permissions: result.user.permissions
      },
      changed: result.changed
    });
  };
}
