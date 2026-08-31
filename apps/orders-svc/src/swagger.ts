import swaggerJsdoc from 'swagger-jsdoc';
import { applyRfc9457ToOpenApi } from '@apipedidos/shared';

import { env } from './env';

export type OpenApiSpecification = Record<string, unknown>;

export const buildOpenApiSpecification = (): OpenApiSpecification => {
  const document = swaggerJsdoc({
    definition: {
      openapi: '3.1.0',
      info: {
        title: 'Orders Service API',
        version: '1.0.0',
        description: 'Gestión de pedidos, asignaciones y seguimiento en ApiPedidos',
      },
      servers: [
        {
          url: `http://localhost:${env.PORT}/api/v1`,
          description: 'Local development',
        },
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
        },
        schemas: {
          EntityReference: {
            type: 'object',
            properties: {
              id: { type: 'integer', format: 'int32' },
              email: { type: 'string', format: 'email' },
              nickname: { type: 'string', nullable: true },
              name: { type: 'string' },
              phone: { type: 'string' },
              contactEmail: { type: 'string', format: 'email', nullable: true },
              deliveryCost: { type: 'number', minimum: 0 },
              isOpen: { type: 'boolean' },
              autoConfirmOrders: { type: 'boolean' },
              metadata: { type: 'object', additionalProperties: true, nullable: true },
            },
            required: ['id'],
          },
          CourierReference: {
            type: 'object',
            properties: {
              id: { type: 'integer', format: 'int32' },
              name: { type: 'string' },
              user: { $ref: '#/components/schemas/EntityReference' },
              available: { type: 'boolean' },
              isOnline: { type: 'boolean' },
            },
            required: ['id'],
          },
          OrderItem: {
            type: 'object',
            properties: {
              productId: {
                type: 'integer',
                format: 'int32',
                description: 'Catalog item id (PRODUCT or SERVICE)',
              },
              sku: { type: 'string' },
              name: { type: 'string' },
              quantity: { type: 'integer' },
              unitPrice: { type: 'number' },
            },
            required: ['productId', 'quantity'],
          },
          OrderHistoryEntry: {
            type: 'object',
            properties: {
              id: { type: 'integer', format: 'int32' },
              fromStatus: { type: 'string', nullable: true },
              toStatus: {
                type: 'string',
                enum: ['PLACED', 'CONFIRMED', 'ASSIGNED', 'PICKED_UP', 'DELIVERED', 'CANCELED'],
              },
              changedBy: { $ref: '#/components/schemas/EntityReference' },
              changedAt: { type: 'string', format: 'date-time' },
            },
            required: ['id', 'toStatus', 'changedBy', 'changedAt'],
          },
          CustomOrderLocation: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              address: { type: 'string' },
              latitude: { type: 'number', minimum: -90, maximum: 90 },
              longitude: { type: 'number', minimum: -180, maximum: 180 },
            },
            required: ['latitude', 'longitude'],
          },
          CustomOrderRequest: {
            type: 'object',
            properties: {
              origin: { $ref: '#/components/schemas/CustomOrderLocation' },
              productDescription: { type: 'string' },
              destination: { $ref: '#/components/schemas/CustomOrderLocation' },
              contactPhone: { type: 'string' },
            },
            required: ['origin', 'productDescription', 'destination', 'contactPhone'],
          },
          Order: {
            type: 'object',
            properties: {
              id: { type: 'integer', format: 'int32' },
              customer: { $ref: '#/components/schemas/EntityReference' },
              merchant: { $ref: '#/components/schemas/EntityReference', nullable: true },
              courier: { $ref: '#/components/schemas/CourierReference', nullable: true },
              orderType: {
                type: 'string',
                enum: ['CATALOG', 'CUSTOM'],
              },
              fulfillmentType: {
                type: 'string',
                enum: ['DELIVERY', 'PICKUP'],
              },
              status: {
                type: 'string',
                enum: ['PLACED', 'CONFIRMED', 'ASSIGNED', 'PICKED_UP', 'DELIVERED', 'CANCELED'],
              },
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/OrderItem' },
              },
              total: { type: 'string', nullable: true },
              currency: { type: 'string' },
              address: { type: 'string', nullable: true },
              notes: { type: 'string', nullable: true },
              customRequest: {
                $ref: '#/components/schemas/CustomOrderRequest',
                nullable: true,
              },
              estimatedDeliveryCost: { type: 'string', nullable: true },
              priceStatus: {
                type: 'string',
                enum: ['PENDING', 'CONFIRMED'],
              },
              version: { type: 'integer' },
              createdAt: { type: 'string', format: 'date-time' },
              updatedAt: { type: 'string', format: 'date-time' },
              history: {
                type: 'array',
                items: { $ref: '#/components/schemas/OrderHistoryEntry' },
              },
            },
            required: [
              'id',
              'customer',
              'merchant',
              'orderType',
              'fulfillmentType',
              'status',
              'items',
              'total',
              'currency',
              'address',
              'customRequest',
              'estimatedDeliveryCost',
              'priceStatus',
              'version',
              'createdAt',
              'updatedAt',
              'history',
            ],
          },
          CreateOrderRequest: {
            type: 'object',
            properties: {
              merchantId: { type: 'integer', format: 'int32' },
              fulfillmentType: {
                type: 'string',
                enum: ['DELIVERY', 'PICKUP'],
                default: 'DELIVERY',
              },
              address: {
                type: 'string',
                nullable: true,
                description: 'Required when fulfillmentType is DELIVERY',
              },
              currency: { type: 'string', minLength: 3, maxLength: 3 },
              notes: { type: 'string' },
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/OrderItem' },
              },
            },
            required: ['merchantId', 'items'],
          },
          CreateCustomOrderRequest: {
            type: 'object',
            properties: {
              origin: {
                allOf: [
                  { $ref: '#/components/schemas/CustomOrderLocation' },
                  {
                    type: 'object',
                    properties: { label: { type: 'string' } },
                    required: ['label'],
                  },
                ],
                description: 'Pickup location; label is required',
              },
              productDescription: { type: 'string', minLength: 1, maxLength: 2000 },
              destination: { $ref: '#/components/schemas/CustomOrderLocation' },
              notes: { type: 'string', maxLength: 1000 },
              contactPhone: { type: 'string', minLength: 6, maxLength: 30 },
              currency: { type: 'string', minLength: 3, maxLength: 3, default: 'PYG' },
            },
            required: ['origin', 'productDescription', 'destination', 'contactPhone'],
          },
          AssignCourierRequest: {
            type: 'object',
            properties: {
              courierId: { type: 'integer', format: 'int32' },
              expectedVersion: { type: 'integer' },
            },
            required: ['courierId', 'expectedVersion'],
          },
          UpdateStatusRequest: {
            type: 'object',
            properties: {
              toStatus: {
                type: 'string',
                enum: ['PLACED', 'CONFIRMED', 'ASSIGNED', 'PICKED_UP', 'DELIVERED', 'CANCELED'],
              },
              expectedVersion: { type: 'integer' },
            },
            required: ['toStatus', 'expectedVersion'],
          },
          ConfirmCustomPriceRequest: {
            type: 'object',
            properties: {
              total: { type: 'number', exclusiveMinimum: 0 },
              expectedVersion: { type: 'integer', minimum: 0 },
            },
            required: ['total', 'expectedVersion'],
          },
          AddOrderItemsRequest: {
            type: 'object',
            properties: {
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/OrderItem' },
              },
              expectedVersion: { type: 'integer' },
            },
            required: ['items', 'expectedVersion'],
          },
          CourierLocation: {
            type: 'object',
            properties: {
              orderId: { type: 'string' },
              courierId: { type: 'integer', format: 'int32' },
              latitude: { type: 'number', minimum: -90, maximum: 90 },
              longitude: { type: 'number', minimum: -180, maximum: 180 },
              accuracyMeters: { type: 'number', minimum: 0 },
              heading: { type: 'number', minimum: 0, exclusiveMaximum: 360 },
              speedMetersPerSecond: { type: 'number', minimum: 0 },
              capturedAt: { type: 'string', format: 'date-time' },
              receivedAt: { type: 'string', format: 'date-time' },
            },
            required: ['orderId', 'courierId', 'latitude', 'longitude', 'capturedAt', 'receivedAt'],
          },
          UpdateCourierLocationRequest: {
            type: 'object',
            properties: {
              latitude: { type: 'number', minimum: -90, maximum: 90 },
              longitude: { type: 'number', minimum: -180, maximum: 180 },
              accuracyMeters: { type: 'number', minimum: 0, maximum: 10000 },
              heading: { type: 'number', minimum: 0, exclusiveMaximum: 360 },
              speedMetersPerSecond: { type: 'number', minimum: 0, maximum: 150 },
              capturedAt: { type: 'string', format: 'date-time' },
            },
            required: ['latitude', 'longitude', 'capturedAt'],
          },
          CourierLocationUpdateResponse: {
            type: 'object',
            properties: {
              data: { $ref: '#/components/schemas/CourierLocation' },
              accepted: { type: 'boolean' },
            },
            required: ['data', 'accepted'],
          },
          CourierLocationResponse: {
            type: 'object',
            properties: {
              data: {
                oneOf: [{ $ref: '#/components/schemas/CourierLocation' }, { type: 'null' }],
              },
            },
            required: ['data'],
          },
          OrdersListResponse: {
            type: 'object',
            properties: {
              data: {
                type: 'array',
                items: { $ref: '#/components/schemas/Order' },
              },
              cursor: { type: 'integer', format: 'int32', nullable: true },
              summary: {
                type: 'object',
                description: 'Present for courier-scoped requests',
                properties: {
                  available: { type: 'boolean' },
                  isOnline: { type: 'boolean' },
                },
                required: ['available', 'isOnline'],
              },
            },
            required: ['data', 'cursor'],
          },
        },
      },
      paths: {
        '/orders': {
          post: {
            summary: 'Create order',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/CreateOrderRequest' },
                },
              },
            },
            responses: {
              '201': {
                description:
                  'Catalog order created in PLACED. DELIVERY waits for merchant confirmation and is then assigned automatically, unless the merchant enabled delayed automatic confirmation. PICKUP remains unassigned.',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Order' },
                  },
                },
              },
              '409': {
                description:
                  'Incompatible fulfillment or no available online courier for a DELIVERY order',
              },
            },
          },
          get: {
            summary: 'List orders by role scope',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            parameters: [
              {
                name: 'status',
                in: 'query',
                schema: { type: 'string' },
                description: 'Comma-separated statuses',
              },
              {
                name: 'expand',
                in: 'query',
                schema: { type: 'string', example: 'customer,merchant,courier' },
                description: 'Comma-separated relations to expand (customer,merchant,courier)',
              },
              {
                name: 'roleScope',
                in: 'query',
                schema: { type: 'string', enum: ['customer', 'merchant', 'courier', 'admin'] },
              },
              {
                name: 'limit',
                in: 'query',
                schema: { type: 'integer', minimum: 1, maximum: 100 },
              },
              {
                name: 'cursor',
                in: 'query',
                schema: { type: 'string', pattern: '^\\d+$' },
              },
            ],
            responses: {
              '200': {
                description: 'Orders collection',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/OrdersListResponse' },
                  },
                },
              },
            },
          },
        },
        '/orders/{orderId}': {
          get: {
            summary: 'Retrieve order with history',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            parameters: [
              {
                name: 'orderId',
                in: 'path',
                required: true,
                schema: { type: 'integer', format: 'int32' },
              },
              {
                name: 'expand',
                in: 'query',
                schema: { type: 'string', example: 'customer,merchant,courier' },
                description: 'Comma-separated relations to expand (customer,merchant,courier)',
              },
            ],
            responses: {
              '200': {
                description: 'Order found',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Order' },
                  },
                },
              },
              '404': {
                description: 'Order not found',
              },
            },
          },
          delete: {
            summary: 'Delete order',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            parameters: [
              {
                name: 'orderId',
                in: 'path',
                required: true,
                schema: { type: 'integer', format: 'int32' },
              },
            ],
            responses: {
              '204': {
                description: 'Order deleted',
              },
              '404': {
                description: 'Order not found',
              },
            },
          },
        },
        '/orders/custom': {
          post: {
            summary: 'Create a custom delivery order without an integrated merchant',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/CreateCustomOrderRequest' },
                },
              },
            },
            responses: {
              '201': {
                description:
                  'Custom delivery order created and assigned to an available online courier with the lowest workload',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Order' },
                  },
                },
              },
              '409': {
                description: 'No available online couriers exist for automatic assignment',
              },
            },
          },
        },
        '/orders/{orderId}/status': {
          patch: {
            summary: 'Update order status',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            parameters: [
              {
                name: 'orderId',
                in: 'path',
                required: true,
                schema: { type: 'integer', format: 'int32' },
              },
            ],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/UpdateStatusRequest' },
                },
              },
            },
            responses: {
              '200': {
                description: 'Status updated',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Order' },
                  },
                },
              },
              '409': {
                description: 'Version conflict',
              },
            },
          },
        },
        '/orders/{orderId}/courier-location': {
          put: {
            summary: 'Update the assigned courier current location',
            description:
              'Stores only the latest sample in Redis and emits courier.location.updated to the order room.',
            security: [{ bearerAuth: [] }],
            tags: ['Tracking'],
            parameters: [
              {
                name: 'orderId',
                in: 'path',
                required: true,
                schema: { type: 'integer', format: 'int32' },
              },
            ],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/UpdateCourierLocationRequest' },
                },
              },
            },
            responses: {
              '200': {
                description: 'Latest location processed',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/CourierLocationUpdateResponse' },
                  },
                },
              },
              '403': { description: 'Courier is not assigned to the order' },
              '409': { description: 'Order is not actively being delivered' },
            },
          },
          get: {
            summary: 'Get the assigned courier latest location',
            description: 'Returns data null when no recent location is available in Redis.',
            security: [{ bearerAuth: [] }],
            tags: ['Tracking'],
            parameters: [
              {
                name: 'orderId',
                in: 'path',
                required: true,
                schema: { type: 'integer', format: 'int32' },
              },
            ],
            responses: {
              '200': {
                description: 'Latest courier location or null',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/CourierLocationResponse' },
                  },
                },
              },
              '403': { description: 'Order is not accessible to the current user' },
              '404': { description: 'Order not found' },
            },
          },
        },
        '/orders/{orderId}/items': {
          patch: {
            summary: 'Add items to an order before courier assignment',
            description: 'Items can only be added while the order is PLACED or CONFIRMED.',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            parameters: [
              {
                name: 'orderId',
                in: 'path',
                required: true,
                schema: { type: 'integer', format: 'int32' },
              },
            ],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/AddOrderItemsRequest' },
                },
              },
            },
            responses: {
              '200': {
                description: 'Order items updated',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Order' },
                  },
                },
              },
              '409': {
                description: 'Version conflict or order is no longer PLACED/CONFIRMED',
              },
            },
          },
        },
        '/orders/{orderId}/price': {
          patch: {
            summary: 'Confirm the final price of an assigned custom delivery order',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            parameters: [
              {
                name: 'orderId',
                in: 'path',
                required: true,
                schema: { type: 'integer', format: 'int32' },
              },
            ],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ConfirmCustomPriceRequest' },
                },
              },
            },
            responses: {
              '200': {
                description: 'Final price confirmed',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Order' },
                  },
                },
              },
              '403': { description: 'Actor is not the assigned courier or an admin' },
              '409': { description: 'Invalid order type, status, or version' },
            },
          },
        },
        '/orders/{orderId}/assign': {
          post: {
            summary: 'Manually assign a confirmed unassigned delivery order',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            parameters: [
              {
                name: 'orderId',
                in: 'path',
                required: true,
                schema: { type: 'integer', format: 'int32' },
              },
            ],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/AssignCourierRequest' },
                },
              },
            },
            responses: {
              '200': {
                description: 'Courier assigned',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Order' },
                  },
                },
              },
              '409': {
                description:
                  'Order is pickup, is not confirmed, is already assigned, or has a version conflict',
              },
            },
          },
        },
      },
    },
    apis: [],
  }) as unknown;

  return applyRfc9457ToOpenApi(document as OpenApiSpecification);
};
