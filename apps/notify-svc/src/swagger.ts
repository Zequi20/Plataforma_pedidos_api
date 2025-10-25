import swaggerJsdoc from 'swagger-jsdoc';

import { env } from './env';

export const buildOpenApiSpecification = () =>
  swaggerJsdoc({
    definition: {
      openapi: '3.1.0',
      info: {
        title: 'Notify Service API',
        version: '1.0.0',
        description: 'Notification delivery service for ApiPedidos'
      },
      servers: [
        {
          url: `http://localhost:${env.PORT}`,
          description: 'Local development'
        }
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT'
          }
        }
      }
    },
    apis: []
  });
