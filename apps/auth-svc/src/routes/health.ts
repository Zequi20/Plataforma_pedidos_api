import type { Express } from 'express';
import type { PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';

import type { MetricsFeature } from '@apipedidos/shared';

interface HealthDependencies {
  logger: Logger;
  prisma: PrismaClient;
  metrics: MetricsFeature;
}

export const registerHealthRoutes = (app: Express, { logger, prisma, metrics }: HealthDependencies) => {
  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'healthy' });
  });

  app.get('/ready', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.status(200).json({ status: 'ready' });
    } catch (error) {
      logger.error({ error }, 'Auth service readiness probe failed');
      res.status(503).json({ status: 'degraded' });
    }
  });

  app.get('/metrics', metrics.endpoint);
};
