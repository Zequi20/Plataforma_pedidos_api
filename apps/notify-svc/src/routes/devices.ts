import type { Express } from 'express';
import { Router } from 'express';
import { DevicePlatform, PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';
import { z } from 'zod';

import { HttpError, type AuthenticatedUser } from '@apipedidos/shared';

import type { RequestHandler } from 'express';

import { DeviceService } from '../modules/devices/device-service';

interface DeviceRoutesDependencies {
  logger: Logger;
  prisma: PrismaClient;
  authenticate: RequestHandler;
}

const registerSchema = z.object({
  fcmToken: z.string().min(10),
  platform: z.nativeEnum(DevicePlatform)
});

export const registerDeviceRoutes = (app: Express, deps: DeviceRoutesDependencies) => {
  const router = Router();
  const deviceService = new DeviceService(deps.prisma);

  router.post('/devices/register', deps.authenticate, async (req, res) => {
    const actor = req.user as AuthenticatedUser | undefined;
    if (!actor) {
      throw new HttpError(401, {
        title: 'Unauthorized',
        detail: 'User session missing'
      });
    }

    const body = registerSchema.parse(req.body);
    const device = await deviceService.registerDevice({
      userId: actor.id,
      fcmToken: body.fcmToken,
      platform: body.platform
    });

    res.status(201).json({
      id: device.id,
      platform: device.platform,
      lastSeenAt: device.lastSeenAt
    });
  });

  router.delete('/devices/:token', deps.authenticate, async (req, res) => {
    const { token } = req.params;
    if (!token) {
      throw new HttpError(400, {
        title: 'Invalid token',
        detail: 'FCM token is required'
      });
    }

    await deviceService.unregisterDevice(token);
    res.status(204).send();
  });

  app.use('/api/v1', router);
};
