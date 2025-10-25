import swaggerJsdoc from 'swagger-jsdoc';

import { env } from './env';

export const buildOpenApiSpecification = () =>
  swaggerJsdoc({
    definition: {
      openapi: '3.1.0',
      info: {
        title: 'Orders Service API',
        version: '1.0.0',
        description: 'Orders domain service for ApiPedidos'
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
