import type { Prisma } from '#prisma/client';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { hasPermission, HttpError, type AuthenticatedUser } from '@apipedidos/shared';

import type { CourierProfile, CourierService } from './courier-service';

const courierIdSchema = z.coerce.number().int().positive();

const metadataSchema = z.record(z.unknown()).nullable();

const createSchema = z.object({
  userId: z.coerce.number().int().positive(),
  name: z.string().min(1).max(255).optional().nullable(),
  metadata: metadataSchema.optional(),
});

const updateSchema = z
  .object({
    name: z.string().min(1).max(255).optional().nullable(),
    metadata: metadataSchema.optional(),
  })
  .refine(data => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

const listQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.coerce.number().int().positive().optional(),
});

type CourierExpandField = 'user';

const courierExpandFields = new Set<CourierExpandField>(['user']);

const parseCourierExpand = (value: unknown): Set<CourierExpandField> => {
  if (!value) {
    return new Set<CourierExpandField>();
  }

  const rawValues = (Array.isArray(value) ? value : String(value).split(',')).map(raw =>
    String(raw),
  );
  const expanded = new Set<CourierExpandField>();

  for (const raw of rawValues) {
    const normalized = raw.trim().toLowerCase();
    if (courierExpandFields.has(normalized as CourierExpandField)) {
      expanded.add(normalized as CourierExpandField);
    }
  }

  return expanded;
};

const merchantScopeForCourierManagement = (actor?: AuthenticatedUser): number | undefined => {
  if (actor?.roles.includes('ADMIN')) {
    return undefined;
  }

  if (
    actor?.roles.includes('MERCHANT') &&
    Number.isSafeInteger(actor.merchantId) &&
    (actor.merchantId ?? 0) > 0
  ) {
    return actor.merchantId;
  }

  throw new HttpError(403, {
    title: 'Forbidden',
    detail: 'A merchant association is required to manage couriers',
  });
};

const presentCourier = (
  courier: CourierProfile,
  expand: Set<CourierExpandField>,
): CourierProfile => ({
  ...courier,
  user: expand.has('user') ? courier.user : { id: courier.user.id },
});

export class CourierController {
  constructor(private readonly courierService: CourierService) {}

  create = async (req: Request, res: Response): Promise<void> => {
    const body = createSchema.parse(req.body);
    const actorId = req.user?.id;
    const result = await this.courierService.createCourier(
      {
        userId: body.userId,
        name: body.name,
        metadata: body.metadata as Prisma.InputJsonValue | null | undefined,
      },
      actorId,
      merchantScopeForCourierManagement(req.user),
    );

    res
      .status(result.created ? 201 : 200)
      .json(presentCourier(result.courier, new Set<CourierExpandField>()));
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const courierId = courierIdSchema.parse(req.params.courierId);
    const body = updateSchema.parse(req.body);
    const courier = await this.courierService.updateCourier(
      courierId,
      {
        name: body.name,
        metadata: body.metadata as Prisma.InputJsonValue | null | undefined,
      },
      merchantScopeForCourierManagement(req.user),
    );

    res.status(200).json(presentCourier(courier, new Set<CourierExpandField>()));
  };

  list = async (req: Request, res: Response): Promise<void> => {
    const query = listQuerySchema.parse(req.query);
    const expand = parseCourierExpand(req.query.expand);
    const couriers = await this.courierService.listCouriers({
      limit: query.limit,
      cursor: query.cursor,
      merchantId: merchantScopeForCourierManagement(req.user),
    });

    res.status(200).json({
      data: couriers.map(courier => presentCourier(courier, expand)),
      cursor: couriers.length > 0 ? couriers[couriers.length - 1].id : null,
    });
  };

  get = async (req: Request, res: Response): Promise<void> => {
    const courierId = courierIdSchema.parse(req.params.courierId);
    const expand = parseCourierExpand(req.query.expand);
    const actor = req.user;
    const canManage = hasPermission(actor, 'auth.couriers:manage');
    const courier = await this.courierService.getCourierById(
      courierId,
      canManage ? merchantScopeForCourierManagement(actor) : undefined,
    );

    if (!courier) {
      throw new HttpError(404, {
        title: 'Courier not found',
        detail: 'Courier does not exist',
      });
    }

    const canRead =
      !!actor && (canManage || actor.courierId === courierId || actor.id === courier.user.id);

    if (!canRead) {
      throw new HttpError(403, {
        title: 'Forbidden',
        detail: 'Not authorized to access courier profile',
      });
    }

    res.status(200).json(presentCourier(courier, expand));
  };

  remove = async (req: Request, res: Response): Promise<void> => {
    const courierId = courierIdSchema.parse(req.params.courierId);
    const actorId = req.user?.id;

    await this.courierService.deleteCourier(
      courierId,
      actorId,
      merchantScopeForCourierManagement(req.user),
    );
    res.status(204).send();
  };
}
