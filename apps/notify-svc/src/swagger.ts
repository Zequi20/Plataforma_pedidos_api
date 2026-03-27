import swaggerJsdoc from 'swagger-jsdoc';
import type { OpenAPIV3_1 } from 'openapi-types';
import { applyRfc9457ToOpenApi } from '@apipedidos/shared';

import { env } from './env';

export const buildOpenApiSpecification = (): OpenAPIV3_1.Document => {
  const definition: OpenAPIV3_1.Document = {
    openapi: '3.1.0',
    info: {
      title: 'Notify Service API',
      version: '1.0.0',
      description: 'Push notifications and realtime delivery for ApiPedidos'
    },
    servers: [
      {
        url: `http://localhost:${env.PORT}/api/v1`,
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
        DeviceRegisterRequest: {
          type: 'object',
          properties: {
            fcmToken: { type: 'string' },
            platform: {
              type: 'string',
              enum: ['android', 'ios', 'web']
            }
          },
          required: ['fcmToken', 'platform']
        },
        DeviceRegisterResponse: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            platform: { type: 'string' },
            lastSeenAt: { type: 'string', format: 'date-time' }
          }
        },
        NotificationTestRequest: {
          type: 'object',
          properties: {
            userId: { type: 'integer', format: 'int32' },
            title: { type: 'string' },
            body: { type: 'string' },
            data: {
              type: 'object',
              additionalProperties: { type: 'string' }
            }
          },
          required: ['userId', 'title', 'body']
        }
      }
    },
    paths: {
      '/devices/register': {
        post: {
          summary: 'Registrar dispositivo FCM',
          security: [{ bearerAuth: [] }],
          tags: ['Devices'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/DeviceRegisterRequest' }
              }
            }
          },
          responses: {
            '201': {
              description: 'Dispositivo registrado',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DeviceRegisterResponse' }
                }
              }
            }
          }
        }
      },
      '/devices/{token}': {
        delete: {
          summary: 'Eliminar token de dispositivo',
          security: [{ bearerAuth: [] }],
          tags: ['Devices'],
          parameters: [
            {
              name: 'token',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            '204': {
              description: 'Dispositivo removido'
            }
          }
        }
      },
      '/notify/test': {
        post: {
          summary: 'Enviar notificación de prueba',
          security: [{ bearerAuth: [] }],
          tags: ['Notifications'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/NotificationTestRequest' }
              }
            }
          },
          responses: {
            '202': {
              description: 'Notificación encolada',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      status: { type: 'string' }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  };

  return applyRfc9457ToOpenApi(swaggerJsdoc({ definition, apis: [] }) as OpenAPIV3_1.Document);
};
