import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { Router } from 'express';
import type { PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';
import { z } from 'zod';

import { HttpError } from '@apipedidos/shared';
import type { AuthenticatedUser } from '@apipedidos/shared';

import { DeviceService, DEVICE_PLATFORM } from '../modules/devices/device-service';

interface DeviceRoutesDependencies {
  logger: Logger;
  prisma: PrismaClient;
  authenticate: RequestHandler;
}

const registerSchema = z.object({
  fcmToken: z.string().min(10),
  platform: z.nativeEnum(DEVICE_PLATFORM),
});

type RequestWithUser = Request & { user?: AuthenticatedUser };

type AsyncRouteHandler = (req: RequestWithUser, res: Response) => Promise<void>;

const asyncHandler =
  (handler: AsyncRouteHandler): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    void handler(req, res).catch(next);
  };

export const registerDeviceRoutes = (app: Express, deps: DeviceRoutesDependencies): void => {
  const router = Router();
  const deviceService = new DeviceService(deps.prisma);

  const handleRegister: AsyncRouteHandler = async (req, res) => {
    const actor = req.user;
    if (!actor) {
      throw new HttpError(401, {
        title: 'Unauthorized',
        detail: 'User session missing',
      });
    }

    const body = registerSchema.parse(req.body);
    const device = await deviceService.registerDevice({
      userId: actor.id,
      fcmToken: body.fcmToken,
      platform: body.platform,
    });

    res.status(201).json({
      id: device.id,
      platform: device.platform,
      lastSeenAt: device.lastSeenAt,
    });
  };

  const handleUnregister: AsyncRouteHandler = async (req, res) => {
    const actor = req.user;
    if (!actor) {
      throw new HttpError(401, {
        title: 'Unauthorized',
        detail: 'User session missing',
      });
    }

    const { token } = req.params;
    if (!token) {
      throw new HttpError(400, {
        title: 'Invalid token',
        detail: 'FCM token is required',
      });
    }

    await deviceService.unregisterDevice(actor.id, token);
    res.status(204).send();
  };

  router.post('/devices/register', deps.authenticate, asyncHandler(handleRegister));
  router.delete('/devices/:token', deps.authenticate, asyncHandler(handleUnregister));

  app.use('/api/v1', router);
};
