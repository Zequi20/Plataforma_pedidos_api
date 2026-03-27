import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import type { PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';

import { HttpError, type MetricsFeature } from '@apipedidos/shared';

interface HealthDependencies {
  logger: Logger;
  prisma: PrismaClient;
  metrics: MetricsFeature;
}

type MaybeAsyncHandler = (req: Request, res: Response, next: NextFunction) => void | Promise<void>;

const isPromiseLike = <T = unknown>(value: unknown): value is PromiseLike<T> => {
  return typeof value === 'object' && value !== null && 'then' in value;
};

const wrapHandler = (handler: MaybeAsyncHandler): RequestHandler => {
  return (req, res, next) => {
    try {
      const result = handler(req, res, next);
      if (isPromiseLike(result)) {
        void result.then(undefined, next);
      }
    } catch (error) {
      next(error);
    }
  };
};

export const registerHealthRoutes = (app: Express, { logger, prisma, metrics }: HealthDependencies): void => {
  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'healthy' });
  });

  app.get('/ready', wrapHandler(async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.status(200).json({ status: 'ready' });
    } catch (error) {
      logger.error({ error }, 'Auth service readiness probe failed');
      throw new HttpError(503, {
        detail: 'Auth service readiness check failed'
      });
    }
  }));

  app.get('/metrics', wrapHandler(metrics.endpoint));
};
