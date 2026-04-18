import type { Express } from 'express';
import type { PrismaClient } from '#prisma/client';
import { HttpError, type Logger, type MetricsFeature } from '@apipedidos/shared';

interface HealthDependencies {
  logger: Logger;
  prisma: PrismaClient;
  metrics: MetricsFeature;
}

export const registerHealthRoutes = (
  app: Express,
  { logger, prisma, metrics }: HealthDependencies
): void => {
  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'healthy' });
  });

  app.get('/ready', (_req, res, next) => {
    void prisma.$queryRaw`SELECT 1`
      .then(() => {
        res.status(200).json({ status: 'ready' });
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        logger.error({ message }, 'Products readiness check failed');
        next(
          new HttpError(503, {
            detail: 'Products readiness check failed'
          })
        );
      });
  });

  app.get('/metrics', (req, res, next) => {
    void metrics.endpoint(req, res, next);
  });
};
