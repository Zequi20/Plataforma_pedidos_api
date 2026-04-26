import { applyRfc9457ToOpenApi } from '@apipedidos/shared';

import { env } from './env';

export const buildOpenApiSpecification = (): Record<string, unknown> => {
  const document: Record<string, unknown> = {
    openapi: '3.0.3',
    info: {
      title: 'Products Service API',
      version: '1.0.0',
      description: 'CRUD de catálogo (productos y servicios) por comercio.',
    },
    servers: [
      {
        url: `http://localhost:${env.PORT}/api/v1`,
      },
    ],
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
      schemas: {
        MerchantSummary: {
          type: 'object',
          properties: {
            id: { type: 'integer', format: 'int64' },
            name: { type: 'string' },
            contactEmail: { type: 'string', format: 'email', nullable: true },
            deliveryCost: { type: 'number', minimum: 0 },
            isOpen: { type: 'boolean' },
            metadata: { type: 'object', additionalProperties: true, nullable: true },
          },
          required: ['id', 'name'],
        },
        Product: {
          type: 'object',
          properties: {
            id: { type: 'integer', format: 'int64' },
            merchantId: { type: 'string', pattern: '^\\d+$' },
            merchant: { $ref: '#/components/schemas/MerchantSummary' },
            type: { type: 'string', enum: ['PRODUCT', 'SERVICE'], default: 'PRODUCT' },
            sku: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string', nullable: true },
            price: { type: 'number', format: 'float' },
            currency: { type: 'string', example: 'PYG' },
            available: { type: 'boolean' },
            metadata: { type: 'object', additionalProperties: true, nullable: true },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        ProductList: {
          type: 'object',
          properties: {
            data: { type: 'array', items: { $ref: '#/components/schemas/Product' } },
            cursor: { type: 'integer', format: 'int64', nullable: true },
          },
        },
        CreateProductInput: {
          type: 'object',
          required: ['merchantId', 'sku', 'name', 'price', 'currency'],
          properties: {
            merchantId: { type: 'string', pattern: '^\\d+$' },
            type: { type: 'string', enum: ['PRODUCT', 'SERVICE'], default: 'PRODUCT' },
            sku: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string' },
            price: { type: 'number', format: 'float' },
            currency: { type: 'string', example: 'PYG' },
            available: { type: 'boolean' },
            metadata: { type: 'object', additionalProperties: true },
          },
        },
        UpdateProductInput: {
          type: 'object',
          properties: {
            merchantId: { type: 'string', pattern: '^\\d+$' },
            type: { type: 'string', enum: ['PRODUCT', 'SERVICE'] },
            sku: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string' },
            price: { type: 'number', format: 'float' },
            currency: { type: 'string', example: 'PYG' },
            available: { type: 'boolean' },
            metadata: { type: 'object', additionalProperties: true },
          },
        },
      },
    },
    paths: {
      '/products': {
        get: {
          summary: 'List products',
          parameters: [
            { in: 'query', name: 'merchantId', schema: { type: 'string', pattern: '^\\d+$' } },
            { in: 'query', name: 'type', schema: { type: 'string', enum: ['PRODUCT', 'SERVICE'] } },
            { in: 'query', name: 'available', schema: { type: 'boolean' } },
            { in: 'query', name: 'q', schema: { type: 'string' } },
            { in: 'query', name: 'limit', schema: { type: 'integer', maximum: 100 } },
            { in: 'query', name: 'cursor', schema: { type: 'integer', format: 'int64' } },
            {
              in: 'query',
              name: 'expand',
              schema: { type: 'string' },
              description: 'Comma-separated relations to expand (merchant)',
            },
          ],
          responses: {
            200: {
              description: 'List of products',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ProductList' },
                },
              },
            },
          },
        },
        post: {
          summary: 'Create product',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateProductInput' },
              },
            },
          },
          responses: {
            201: {
              description: 'Product created',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Product' },
                },
              },
            },
          },
        },
      },
      '/products/{productId}': {
        get: {
          summary: 'Get product by id',
          parameters: [
            {
              in: 'path',
              name: 'productId',
              required: true,
              schema: { type: 'integer', format: 'int64' },
            },
          ],
          responses: {
            200: {
              description: 'Product details',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Product' },
                },
              },
            },
            404: { description: 'Not found' },
          },
        },
        patch: {
          summary: 'Update product',
          parameters: [
            {
              in: 'path',
              name: 'productId',
              required: true,
              schema: { type: 'integer', format: 'int64' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UpdateProductInput' },
              },
            },
          },
          responses: {
            200: {
              description: 'Product updated',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Product' },
                },
              },
            },
            404: { description: 'Not found' },
          },
        },
        delete: {
          summary: 'Delete product',
          parameters: [
            {
              in: 'path',
              name: 'productId',
              required: true,
              schema: { type: 'integer', format: 'int64' },
            },
          ],
          responses: {
            204: { description: 'Product deleted' },
            404: { description: 'Not found' },
          },
        },
      },
    },
  };

  return applyRfc9457ToOpenApi(document);
};
