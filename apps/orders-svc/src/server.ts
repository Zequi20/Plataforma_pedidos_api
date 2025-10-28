import 'express-async-errors';

import compression from 'compression';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';

import {
  createErrorHandler,
  createHttpMetrics,
  createIdempotencyMiddleware,
  createRequestLogger,
  requestIdMiddleware
} from '@apipedidos/shared';
import type { PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import { env } from './env';
import { NamespacedIdempotencyStore } from './infra/idempotency-store';
import { createAuthenticate } from './middleware/authenticate';
import { AuthClient } from './modules/auth/auth-client';
import { registerOrderRoutes } from './routes/orders';
import { registerHealthRoutes } from './routes/health';
import { buildOpenApiSpecification } from './swagger';
import { OrdersGateway } from './ws/orders-gateway';

export interface AppDependencies {
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
  gateway: OrdersGateway;
}

export const createApp = ({ logger, prisma, redis, gateway }: AppDependencies) => {
  const app = express();
  const metrics = createHttpMetrics(env.SERVICE_NAME);
  const idempotencyStore = new NamespacedIdempotencyStore(prisma, redis);
  const authClient = new AuthClient(logger);
  const authenticate = createAuthenticate(authClient);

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

  const document = buildOpenApiSpecification();
  registerHealthRoutes(app, { logger, prisma, metrics });
  registerOrderRoutes(app, { logger, prisma, redis, gateway, authenticate });

  app.use('/docs', swaggerUi.serve, swaggerUi.setup(document));
  app.get('/openapi.json', (_req, res) => res.json(document));

  app.use(createErrorHandler(logger));

  return app;
};
