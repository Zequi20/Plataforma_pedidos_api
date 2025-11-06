import type {
  Express,
  NextFunction,
  Request,
  RequestHandler,
  Response
} from 'express';
import type { PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';

import type { MetricsFeature } from '@apipedidos/shared';

interface HealthDependencies {
  logger: Logger;
  prisma: PrismaClient;
  metrics: MetricsFeature;
}

type AsyncRouteHandler = (req: Request, res: Response) => Promise<void>;

const asyncHandler = (handler: AsyncRouteHandler): RequestHandler => (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  void handler(req, res).catch(next);
};

export const registerHealthRoutes = (
  app: Express,
  { logger, prisma, metrics }: HealthDependencies
): void => {
  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'healthy' });
  });

  app.get(
    '/ready',
    asyncHandler(async (_req, res) => {
      try {
        await prisma.$queryRaw`SELECT 1`;
        res.status(200).json({ status: 'ready' });
      } catch (error) {
        logger.error({ error }, 'Notify readiness probe failed');
        res.status(503).json({ status: 'degraded' });
      }
    })
  );

  app.get('/metrics', metrics.endpoint);
};
