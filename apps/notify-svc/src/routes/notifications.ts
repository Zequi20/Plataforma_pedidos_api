import type {
  Express,
  NextFunction,
  Request,
  RequestHandler,
  Response
} from 'express';
import { Router } from 'express';
import type { PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';
import { z } from 'zod';

import { authorize } from '../middleware/authorize';
import type { PushQueue } from '../modules/notifications/push-queue';

const testNotificationSchema = z.object({
  userId: z.coerce.number().int().positive(),
  title: z.string().min(1),
  body: z.string().min(1),
  data: z.record(z.string(), z.string()).optional()
});

interface NotificationRoutesDependencies {
  logger: Logger;
  prisma: PrismaClient;
  authenticate: RequestHandler;
  pushQueue: PushQueue;
}

type AsyncRouteHandler = (req: Request, res: Response) => Promise<void>;

const asyncHandler = (handler: AsyncRouteHandler): RequestHandler => (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  void handler(req, res).catch(next);
};

export const registerNotificationRoutes = (
  app: Express,
  deps: NotificationRoutesDependencies
): void => {
  const router = Router();

  router.post(
    '/notify/test',
    deps.authenticate,
    authorize('notifications:send'),
    asyncHandler(async (req, res) => {
      const body = testNotificationSchema.parse(req.body);

      await deps.pushQueue.enqueue({
        jobId: `test:${Date.now()}:${body.userId}`,
        userId: body.userId,
        template: 'manual.test',
        payload: {
          title: body.title,
          body: body.body,
          data: body.data
        }
      });

      res.status(202).json({ status: 'queued' });
    })
  );

  app.use('/api/v1', router);
};
