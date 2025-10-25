import type { Express } from 'express';
import { Router } from 'express';
import { NotificationChannel, PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';
import { z } from 'zod';

import { HttpError, type AuthenticatedUser } from '@apipedidos/shared';

import { NotificationService } from '../modules/notifications/notification-service';
import { authenticate } from '../middleware/authenticate';
import { ensurePermission } from '../middleware/ensure-permission';

interface NotificationDependencies {
  logger: Logger;
  prisma: PrismaClient;
}

const createNotificationSchema = z.object({
  recipient: z.string().min(3),
  channel: z.nativeEnum(NotificationChannel),
  subject: z.string().max(200).optional(),
  body: z.string().min(1)
});

export const registerNotificationRoutes = (app: Express, deps: NotificationDependencies) => {
  const router = Router();
  const service = new NotificationService(deps.prisma, deps.logger);

  router.post(
    '/notifications',
    authenticate,
    ensurePermission('notifications:send'),
    async (req, res) => {
      const actor = req.user as AuthenticatedUser | undefined;
      if (!actor) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'User session missing'
        });
      }

      const body = createNotificationSchema.parse(req.body);
      const notification = await service.createNotification(body);
      res.status(202).json({
        id: notification.id,
        status: notification.status,
        recipient: notification.recipient,
        channel: notification.channel,
        createdAt: notification.createdAt
      });
    }
  );

  router.get(
    '/notifications',
    authenticate,
    ensurePermission('notifications:read'),
    async (_req, res) => {
      const notifications = await service.listNotifications();
      res.status(200).json(
        notifications.map(notification => ({
          id: notification.id,
          recipient: notification.recipient,
          channel: notification.channel,
          status: notification.status,
          subject: notification.subject,
          sentAt: notification.sentAt,
          createdAt: notification.createdAt
        }))
      );
    }
  );

  app.use('/api/v1', router);
};
