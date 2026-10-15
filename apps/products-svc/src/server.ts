import 'express-async-errors';

import compression from 'compression';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';

import {
  createErrorHandler,
  createHttpMetrics,
  createIdempotencyMiddleware,
  createNotFoundHandler,
  createRequestLogger,
  requestIdMiddleware,
  type Logger,
} from '@apipedidos/shared';
import type { PrismaClient } from '#prisma/client';
import type { Redis } from 'ioredis';

import { env, isProduction } from './env';
import { NamespacedIdempotencyStore } from './infra/idempotency-store';
import { createAuthenticate } from './middleware/authenticate';
import { AuthClient } from './modules/auth/auth-client';
import { registerProductRoutes } from './routes/products';
import { registerHealthRoutes } from './routes/health';
import { buildOpenApiSpecification } from './swagger';
import type { ProductsGateway } from './ws/products-gateway';

export interface AppDependencies {
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
  authClient?: AuthClient;
  gateway?: ProductsGateway;
}

export const createApp = ({
  logger,
  prisma,
  redis,
  authClient: configuredAuthClient,
  gateway,
}: AppDependencies): Express => {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY_HOPS ?? (isProduction ? 1 : false));
  const metrics = createHttpMetrics(env.SERVICE_NAME);
  const idempotencyStore = new NamespacedIdempotencyStore(prisma, redis);
  const authClient = configuredAuthClient ?? new AuthClient(logger);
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
  registerProductRoutes(app, { logger, prisma, redis, authenticate, authClient, gateway });

  app.use(
    '/docs',
    swaggerUi.serve,
    swaggerUi.setup(undefined, {
      swaggerOptions: { url: '/openapi.json' },
    }),
  );
  app.get('/openapi.json', (_req, res) => res.json(document));

  app.use(createNotFoundHandler());
  app.use(createErrorHandler(logger));

  return app;
};
