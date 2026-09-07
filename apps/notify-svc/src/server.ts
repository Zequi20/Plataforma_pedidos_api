import 'express-async-errors';

import compression from 'compression';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';

import {
  createErrorHandler,
  createHttpMetrics,
  createNotFoundHandler,
  createRequestLogger,
  requestIdMiddleware
} from '@apipedidos/shared';
import type { PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';
import type { Express, RequestHandler } from 'express';
import type { OpenAPIV3_1 } from 'openapi-types';

import { env } from './env';
import { registerNotificationRoutes } from './routes/notifications';
import { registerDeviceRoutes } from './routes/devices';
import { registerFeedbackRoutes } from './routes/feedback';
import { registerHealthRoutes } from './routes/health';
import { buildOpenApiSpecification } from './swagger';
import type { PushQueue } from './modules/notifications/push-queue';

export interface AppDependencies {
  logger: Logger;
  prisma: PrismaClient;
  authenticate: RequestHandler;
  pushQueue: PushQueue;
}

export const createApp = ({ logger, prisma, authenticate, pushQueue }: AppDependencies): Express => {
  const app = express();
  const metrics = createHttpMetrics(env.SERVICE_NAME);

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors());
  app.use(compression());
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(requestIdMiddleware);
  app.use(createRequestLogger(logger));
  app.use(metrics.middleware);

  const document: OpenAPIV3_1.Document = buildOpenApiSpecification();
  registerHealthRoutes(app, { logger, prisma, metrics });
  registerDeviceRoutes(app, { logger, prisma, authenticate });
  registerFeedbackRoutes(app, { prisma, authenticate });
  registerNotificationRoutes(app, { logger, prisma, authenticate, pushQueue });

  app.post('/api/v1/ws/ping', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use(
    '/docs',
    swaggerUi.serve,
    swaggerUi.setup(document as unknown as Parameters<typeof swaggerUi.setup>[0])
  );
  app.get('/openapi.json', (_req, res) => res.json(document));

  app.use(createNotFoundHandler());
  app.use(createErrorHandler(logger));

  return app;
};
