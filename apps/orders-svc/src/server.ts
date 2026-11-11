import 'express-async-errors';

import compression from 'compression';
import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';

import {
  createErrorHandler,
  createHttpMetrics,
  createNotFoundHandler,
  createRequestLogger,
  requestIdMiddleware,
  type Logger,
} from '@apipedidos/shared';
import type { PrismaClient } from '#prisma/client';
import type { Redis } from 'ioredis';

import { env, isProduction } from './env';
import { createAuthenticate } from './middleware/authenticate';
import { AuthClient } from './modules/auth/auth-client';
import { ProductsClient } from './modules/products/products-client';
import type { OrderService } from './modules/orders/order-service';
import { registerOrderRoutes } from './routes/orders';
import { registerHealthRoutes } from './routes/health';
import { registerLogisticsRoutes, type LogisticsServices } from './routes/logistics';
import { buildOpenApiSpecification } from './swagger';
import type { OrdersGateway } from './ws/orders-gateway';

export interface AppDependencies {
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
  gateway: OrdersGateway;
  authClient?: AuthClient;
  orderService?: OrderService;
  /** Overrides LOGISTICS_ENABLED (tests). */
  logisticsEnabled?: boolean;
  logisticsServices?: LogisticsServices;
}

export const createApp = ({
  logger,
  prisma,
  redis,
  gateway,
  authClient: existingAuthClient,
  orderService,
  logisticsEnabled = env.LOGISTICS_ENABLED,
  logisticsServices,
}: AppDependencies): Express => {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY_HOPS ?? (isProduction ? 1 : false));
  const metrics = createHttpMetrics(env.SERVICE_NAME);
  const authClient = existingAuthClient ?? new AuthClient(logger);
  const productsClient = new ProductsClient(logger);
  const authenticate = createAuthenticate(authClient);

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors());
  app.use(compression());
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(requestIdMiddleware);
  app.use(createRequestLogger(logger) as unknown as RequestHandler);
  app.use(metrics.middleware);

  const document = buildOpenApiSpecification();
  registerHealthRoutes(app, { logger, prisma, metrics });
  registerOrderRoutes(app, {
    logger,
    prisma,
    redis,
    gateway,
    authenticate,
    productsClient,
    authClient,
    orderService,
  });
  if (logisticsEnabled) {
    registerLogisticsRoutes(app, {
      logger,
      prisma,
      redis,
      authenticate,
      authClient,
      services: logisticsServices,
    });
  }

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
