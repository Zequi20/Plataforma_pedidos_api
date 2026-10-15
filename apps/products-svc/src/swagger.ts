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
        ProductAvailabilityStatus: {
          type: 'string',
          enum: ['AVAILABLE', 'PAUSED', 'OUT_OF_STOCK', 'INACTIVE'],
          description:
            'Estado canónico: AVAILABLE (Activo, visible y comprable); PAUSED (visible, pausado y bloqueado); OUT_OF_STOCK (visible, sin stock y bloqueado); INACTIVE (oculto y bloqueado). Sólo AVAILABLE mantiene available=true.',
        },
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
            catalogNumber: {
              type: 'integer',
              minimum: 1,
              description: 'Stable sequential number, unique within the merchant catalog.',
            },
            merchant: { $ref: '#/components/schemas/MerchantSummary' },
            type: { type: 'string', enum: ['PRODUCT', 'SERVICE'], default: 'PRODUCT' },
            sku: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string', nullable: true },
            price: { type: 'number', format: 'float' },
            currency: { type: 'string', example: 'PYG' },
            available: { type: 'boolean' },
            availabilityStatus: { $ref: '#/components/schemas/ProductAvailabilityStatus' },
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
          required: ['merchantId', 'name', 'price', 'currency'],
          properties: {
            merchantId: { type: 'string', pattern: '^\\d+$' },
            type: { type: 'string', enum: ['PRODUCT', 'SERVICE'], default: 'PRODUCT' },
            sku: {
              type: 'string',
              description: 'Optional unique code. A SKU-{UUID} value is generated when omitted.',
            },
            name: { type: 'string' },
            description: { type: 'string' },
            price: { type: 'number', format: 'float' },
            currency: { type: 'string', example: 'PYG' },
            available: { type: 'boolean' },
            availabilityStatus: { $ref: '#/components/schemas/ProductAvailabilityStatus' },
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
            availabilityStatus: { $ref: '#/components/schemas/ProductAvailabilityStatus' },
            metadata: { type: 'object', additionalProperties: true },
          },
        },
        ProductImportError: {
          type: 'object',
          properties: {
            row: { type: 'integer', minimum: 2 },
            sku: { type: 'string' },
            field: { type: 'string' },
            message: { type: 'string' },
          },
          required: ['row', 'message'],
        },
        ProductImportResult: {
          type: 'object',
          properties: {
            processed: { type: 'integer', minimum: 0 },
            created: { type: 'integer', minimum: 0 },
            failed: { type: 'integer', minimum: 0 },
            errors: {
              type: 'array',
              items: { $ref: '#/components/schemas/ProductImportError' },
            },
          },
          required: ['processed', 'created', 'failed', 'errors'],
        },
      },
    },
    paths: {
      '/products': {
        get: {
          summary: 'List products',
          description:
            'CUSTOMER/COURIER reciben AVAILABLE, PAUSED y OUT_OF_STOCK; INACTIVE queda oculto. MERCHANT/ADMIN pueden consultar y filtrar todos los estados. Sin token responde como invitado: vista de cliente, `expand` ignorado y límite de consultas por IP.',
          parameters: [
            { in: 'query', name: 'merchantId', schema: { type: 'string', pattern: '^\\d+$' } },
            { in: 'query', name: 'type', schema: { type: 'string', enum: ['PRODUCT', 'SERVICE'] } },
            { in: 'query', name: 'available', schema: { type: 'boolean' } },
            {
              in: 'query',
              name: 'availabilityStatus',
              schema: { $ref: '#/components/schemas/ProductAvailabilityStatus' },
            },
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
      '/products/import': {
        post: {
          summary: 'Import products from Excel',
          description:
            'Imports products from a .xlsx template. merchantId is resolved from the current session by default; an administrator may provide a target merchantId. Blank SKUs are generated automatically and provided duplicate SKUs are rejected per row.',
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['file'],
                  properties: {
                    merchantId: {
                      type: 'integer',
                      format: 'int32',
                      minimum: 1,
                      description:
                        'Optional target merchant for administrators. Required when the administrator session is not linked to a merchant.',
                    },
                    file: {
                      type: 'string',
                      format: 'binary',
                      description:
                        'XLSX file with columns: sku, name, description, price, currency, available, type, metadata',
                    },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: 'Import completed with per-row results',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ProductImportResult' },
                },
              },
            },
            400: { description: 'Invalid import file or template' },
            413: { description: 'Import file too large' },
          },
        },
      },
      '/products/{productId}': {
        get: {
          summary: 'Get product by id',
          description: 'Works without a token (guest catalog browsing, rate limited per IP).',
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
