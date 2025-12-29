import { Prisma } from '#prisma/client';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { hasPermission, HttpError } from '@apipedidos/shared';

import type { CourierService } from './courier-service';

const courierIdSchema = z.coerce.number().int().positive();

const metadataSchema = z.record(z.unknown()).nullable();

const createSchema = z.object({
  userId: z.coerce.number().int().positive(),
  metadata: metadataSchema.optional()
});

const updateSchema = z.object({
  metadata: metadataSchema
});

export class CourierController {
  constructor(private readonly courierService: CourierService) {}

  create = async (req: Request, res: Response): Promise<void> => {
    const body = createSchema.parse(req.body);
    const actorId = req.user?.id;
    const result = await this.courierService.createCourier({
      userId: body.userId,
      metadata: body.metadata as Prisma.InputJsonValue | null | undefined
    }, actorId);

    res.status(result.created ? 201 : 200).json(result.courier);
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const courierId = courierIdSchema.parse(req.params.courierId);
    const body = updateSchema.parse(req.body);
    const courier = await this.courierService.updateCourier(courierId, {
      metadata: body.metadata as Prisma.InputJsonValue | null
    });

    res.status(200).json(courier);
  };

  get = async (req: Request, res: Response): Promise<void> => {
    const courierId = courierIdSchema.parse(req.params.courierId);
    const courier = await this.courierService.getCourierById(courierId);

    if (!courier) {
      throw new HttpError(404, {
        title: 'Courier not found',
        detail: 'Courier does not exist'
      });
    }

    const actor = req.user;
    const canRead =
      !!actor &&
      (hasPermission(actor, 'auth.users:read') ||
        actor.courierId === courierId ||
        actor.id === courier.userId);

    if (!canRead) {
      throw new HttpError(403, {
        title: 'Forbidden',
        detail: 'Not authorized to access courier profile'
      });
    }

    res.status(200).json(courier);
  };
}
