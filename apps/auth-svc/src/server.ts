import 'express-async-errors';

import compression from 'compression';
import cors from 'cors';
import express from 'express';
import type { Express } from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';

import {
  createErrorHandler,
  createHttpMetrics,
  createIdempotencyMiddleware,
  createNotFoundHandler,
  createRequestLogger,
  requestIdMiddleware
} from '@apipedidos/shared';
import type { PrismaClient } from '#prisma/client';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import { env, isProduction } from './env';
import { NamespacedIdempotencyStore } from './infra/idempotency-store';
import { buildOpenApiSpecification } from './swagger';
import { registerAuthRoutes } from './routes/auth';
import { registerHealthRoutes } from './routes/health';
import { registerLegalRoutes } from './routes/legal';

export interface AppDependencies {
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
}

export const createApp = ({ logger, prisma, redis }: AppDependencies): Express => {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY_HOPS ?? (isProduction ? 1 : false));
  const metrics = createHttpMetrics(env.SERVICE_NAME);
  const idempotencyStore = new NamespacedIdempotencyStore(redis);

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors());
  app.use(compression());
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(requestIdMiddleware);
  app.use(createRequestLogger(logger));
  app.use(metrics.middleware);
  app.use(createIdempotencyMiddleware(idempotencyStore));

  const openApiDocument = buildOpenApiSpecification();
  registerHealthRoutes(app, { logger, prisma, metrics });
  registerAuthRoutes(app, { logger, prisma, redis });
  registerLegalRoutes(app, { logger, prisma, redis });

  app.use(
    '/docs',
    swaggerUi.serve,
    swaggerUi.setup(undefined, {
      swaggerOptions: { url: '/openapi.json' }
    })
  );
  app.get('/openapi.json', (_req, res) => {
    res.json(openApiDocument);
  });

  app.use(createNotFoundHandler());
  app.use(createErrorHandler(logger));

  return app;
};
