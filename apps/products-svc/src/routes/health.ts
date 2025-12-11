import type { Express } from 'express';
import type { PrismaClient } from '#prisma/client';
import type { Logger } from '@apipedidos/shared';

import type { MetricsFeature } from '@apipedidos/shared';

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

  app.get('/ready', (_req, res) => {
    prisma.$queryRaw`SELECT 1`
      .then(() => {
        res.status(200).json({ status: 'ready' });
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        logger.error({ message }, 'Products readiness check failed');
        res.status(503).json({ status: 'degraded' });
      });
  });

  app.get('/metrics', (req, res, next) => {
    void metrics.endpoint(req, res, next);
  });
};
