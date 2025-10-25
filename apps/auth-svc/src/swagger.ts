import swaggerJsdoc from 'swagger-jsdoc';

import { env } from './env';

export const buildOpenApiSpecification = () =>
  swaggerJsdoc({
    definition: {
      openapi: '3.1.0',
      info: {
        title: 'Auth Service API',
        version: '1.0.0',
        description: 'Authentication and authorization service for ApiPedidos'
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
        },
        schemas: {
          Problem: {
            type: 'object',
            properties: {
              type: { type: 'string' },
              title: { type: 'string' },
              status: { type: 'integer' },
              detail: { type: 'string' },
              instance: { type: 'string' }
            }
          },
          AuthTokens: {
            type: 'object',
            properties: {
              accessToken: { type: 'string' },
              refreshToken: { type: 'string' }
            }
          }
        }
      }
    },
    apis: []
  });
