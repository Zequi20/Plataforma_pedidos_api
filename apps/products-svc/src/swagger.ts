import { env } from './env';

export const buildOpenApiSpecification = (): Record<string, unknown> => ({
  openapi: '3.0.3',
  info: {
    title: 'Products Service API',
    version: '1.0.0',
    description: 'CRUD de productos para catálogos por comercio.'
  },
  servers: [
    {
      url: `http://localhost:${env.PORT}/api/v1`
    }
  ],
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT'
      }
    },
    schemas: {
      Product: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          merchantId: { type: 'string', format: 'uuid' },
          sku: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string', nullable: true },
          price: { type: 'number', format: 'float' },
          currency: { type: 'string', example: 'USD' },
          available: { type: 'boolean' },
          metadata: { type: 'object', additionalProperties: true, nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' }
        }
      },
      ProductList: {
        type: 'object',
        properties: {
          data: { type: 'array', items: { $ref: '#/components/schemas/Product' } },
          cursor: { type: 'string', format: 'uuid', nullable: true }
        }
      },
      CreateProductInput: {
        type: 'object',
        required: ['merchantId', 'sku', 'name', 'price', 'currency'],
        properties: {
          merchantId: { type: 'string', format: 'uuid' },
          sku: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          price: { type: 'number', format: 'float' },
          currency: { type: 'string', example: 'USD' },
          available: { type: 'boolean' },
          metadata: { type: 'object', additionalProperties: true }
        }
      },
      UpdateProductInput: {
        type: 'object',
        properties: {
          merchantId: { type: 'string', format: 'uuid' },
          sku: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          price: { type: 'number', format: 'float' },
          currency: { type: 'string', example: 'USD' },
          available: { type: 'boolean' },
          metadata: { type: 'object', additionalProperties: true }
        }
      }
    }
  },
  paths: {
    '/products': {
      get: {
        summary: 'List products',
        parameters: [
          { in: 'query', name: 'merchantId', schema: { type: 'string', format: 'uuid' } },
          { in: 'query', name: 'available', schema: { type: 'boolean' } },
          { in: 'query', name: 'q', schema: { type: 'string' } },
          { in: 'query', name: 'limit', schema: { type: 'integer', maximum: 100 } },
          { in: 'query', name: 'cursor', schema: { type: 'string', format: 'uuid' } }
        ],
        responses: {
          200: {
            description: 'List of products',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ProductList' }
              }
            }
          }
        }
      },
      post: {
        summary: 'Create product',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateProductInput' }
            }
          }
        },
        responses: {
          201: {
            description: 'Product created',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Product' }
              }
            }
          }
        }
      }
    },
    '/products/{productId}': {
      get: {
        summary: 'Get product by id',
        parameters: [
          { in: 'path', name: 'productId', required: true, schema: { type: 'string', format: 'uuid' } }
        ],
        responses: {
          200: {
            description: 'Product details',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Product' }
              }
            }
          },
          404: { description: 'Not found' }
        }
      },
      patch: {
        summary: 'Update product',
        parameters: [
          { in: 'path', name: 'productId', required: true, schema: { type: 'string', format: 'uuid' } }
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpdateProductInput' }
            }
          }
        },
        responses: {
          200: {
            description: 'Product updated',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Product' }
              }
            }
          },
          404: { description: 'Not found' }
        }
      }
    }
  }
});
