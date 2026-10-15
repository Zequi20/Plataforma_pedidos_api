import swaggerJsdoc from 'swagger-jsdoc';
import { applyRfc9457ToOpenApi, ORDER_STATUS_VALUES } from '@apipedidos/shared';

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
                enum: [...ORDER_STATUS_VALUES],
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
                enum: [...ORDER_STATUS_VALUES],
              },
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/OrderItem' },
              },
              subtotal: {
                type: 'string',
                nullable: true,
                description: 'Catalog orders: items only. Null for custom orders',
              },
              deliveryFee: {
                type: 'string',
                nullable: true,
                description:
                  'Catalog orders: merchant delivery cost (0 for pickup). Included in total',
              },
              total: { type: 'string', nullable: true },
              paymentMethod: { type: 'string', enum: ['CASH', 'TRANSFER'], nullable: true },
              cashAmount: {
                type: 'string',
                nullable: true,
                description: 'Cash the customer will pay with (CASH only)',
              },
              changeDue: {
                type: 'string',
                nullable: true,
                description: 'cashAmount - total, when the total is known and covered',
              },
              currency: { type: 'string' },
              address: { type: 'string', nullable: true },
              addressReference: { type: 'string', nullable: true },
              deliveryLocation: {
                type: 'object',
                nullable: true,
                properties: {
                  latitude: { type: 'number' },
                  longitude: { type: 'number' },
                },
              },
              contactPhone: { type: 'string', nullable: true },
              notes: { type: 'string', nullable: true },
              customRequest: {
                $ref: '#/components/schemas/CustomOrderRequest',
                nullable: true,
              },
              estimatedDeliveryCost: { type: 'string', nullable: true },
              estimatedDeliveryAt: {
                type: 'string',
                format: 'date-time',
                description:
                  'UTC instant when the complete order is expected to be available for delivery or pickup',
              },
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
              'estimatedDeliveryAt',
              'priceStatus',
              'version',
              'createdAt',
              'updatedAt',
              'history',
            ],
          },
          OrderStatusContract: {
            type: 'object',
            description:
              'Versioned order status contract shared by the customer, merchant and courier clients',
            properties: {
              schemaVersion: { type: 'integer', minimum: 1 },
              canonicalStatuses: {
                type: 'array',
                items: { type: 'string', enum: [...ORDER_STATUS_VALUES] },
              },
              fulfillmentTypes: {
                type: 'array',
                items: { type: 'string', enum: ['DELIVERY', 'PICKUP'] },
              },
              aliases: {
                type: 'object',
                additionalProperties: { type: 'string', enum: [...ORDER_STATUS_VALUES] },
              },
              workflows: {
                type: 'object',
                additionalProperties: {
                  type: 'array',
                  items: { type: 'string', enum: [...ORDER_STATUS_VALUES] },
                },
              },
              visualTimelines: {
                type: 'object',
                additionalProperties: true,
              },
              terminalStatuses: {
                type: 'array',
                items: { type: 'string', enum: [...ORDER_STATUS_VALUES] },
              },
              courierTrackingStatuses: {
                type: 'array',
                items: { type: 'string', enum: [...ORDER_STATUS_VALUES] },
              },
              labels: {
                type: 'object',
                additionalProperties: true,
              },
            },
            required: [
              'schemaVersion',
              'canonicalStatuses',
              'fulfillmentTypes',
              'aliases',
              'workflows',
              'visualTimelines',
              'terminalStatuses',
              'courierTrackingStatuses',
              'labels',
            ],
          },
          CourierOffer: {
            type: 'object',
            properties: {
              id: { type: 'integer', format: 'int32' },
              orderId: { type: 'integer', format: 'int32' },
              courierId: { type: 'integer', format: 'int32' },
              round: { type: 'integer', minimum: 1 },
              sequence: { type: 'integer', minimum: 1 },
              merchantFavorite: { type: 'boolean' },
              status: {
                type: 'string',
                enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED'],
              },
              offeredAt: { type: 'string', format: 'date-time' },
              expiresAt: { type: 'string', format: 'date-time' },
              respondedAt: { type: ['string', 'null'], format: 'date-time' },
              order: { $ref: '#/components/schemas/Order' },
            },
            required: [
              'id',
              'orderId',
              'courierId',
              'round',
              'sequence',
              'merchantFavorite',
              'status',
              'offeredAt',
              'expiresAt',
              'respondedAt',
            ],
          },
          CurrentCourierOfferResponse: {
            type: 'object',
            properties: {
              data: {
                oneOf: [{ $ref: '#/components/schemas/CourierOffer' }, { type: 'null' }],
              },
              serverNow: { type: 'string', format: 'date-time' },
            },
            required: ['data', 'serverNow'],
          },
          CourierOfferStatusResponse: {
            type: 'object',
            properties: {
              data: { $ref: '#/components/schemas/CourierOffer' },
              serverNow: { type: 'string', format: 'date-time' },
            },
            required: ['data', 'serverNow'],
          },
          OperationalMessage: {
            type: 'object',
            properties: {
              id: { type: 'integer', format: 'int32' },
              orderId: { type: 'integer', format: 'int32' },
              senderId: { type: 'integer', format: 'int32' },
              courierId: { type: 'integer', format: 'int32' },
              type: {
                type: 'string',
                enum: ['ARRIVING', 'ADDRESS_NOT_FOUND', 'TRAFFIC_DELAY', 'DELIVERY_ISSUE', 'OTHER'],
              },
              text: { type: 'string', minLength: 1, maxLength: 300 },
              createdAt: { type: 'string', format: 'date-time' },
            },
            required: ['id', 'orderId', 'senderId', 'courierId', 'type', 'text', 'createdAt'],
          },
          SendOperationalMessageRequest: {
            type: 'object',
            properties: {
              type: {
                type: 'string',
                enum: ['ARRIVING', 'ADDRESS_NOT_FOUND', 'TRAFFIC_DELAY', 'DELIVERY_ISSUE', 'OTHER'],
              },
              text: {
                type: 'string',
                minLength: 1,
                maxLength: 300,
                description: 'Required only when type is OTHER',
              },
            },
            required: ['type'],
          },
          OperationalMessageResponse: {
            type: 'object',
            properties: {
              data: { $ref: '#/components/schemas/OperationalMessage' },
            },
            required: ['data'],
          },
          OperationalMessagesListResponse: {
            type: 'object',
            properties: {
              data: {
                type: 'array',
                items: { $ref: '#/components/schemas/OperationalMessage' },
              },
              cursor: {
                type: ['integer', 'null'],
                format: 'int32',
                description: 'ID of the last message when another page is available',
              },
            },
            required: ['data', 'cursor'],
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
                description: 'Required when fulfillmentType is DELIVERY. Human-readable address',
              },
              addressReference: {
                type: 'string',
                maxLength: 255,
                description: 'Floor, apartment, gate or landmark',
              },
              deliveryLocation: {
                type: 'object',
                description: 'Delivery pin; ignored for PICKUP',
                properties: {
                  latitude: { type: 'number', minimum: -90, maximum: 90 },
                  longitude: { type: 'number', minimum: -180, maximum: 180 },
                },
                required: ['latitude', 'longitude'],
              },
              contactPhone: { type: 'string', minLength: 6, maxLength: 30 },
              deliveryFee: {
                type: 'number',
                minimum: 0,
                description:
                  'Fee shown to the customer. If it differs from the merchant fee the request fails with 409 "Delivery fee changed" and `deliveryFee` holds the current value',
              },
              paymentMethod: { type: 'string', enum: ['CASH', 'TRANSFER'] },
              cashAmount: {
                type: 'number',
                exclusiveMinimum: 0,
                description:
                  'Only with CASH. Must cover the total including delivery (400 "Cash amount too low")',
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
              paymentMethod: { type: 'string', enum: ['CASH', 'TRANSFER'] },
              cashAmount: {
                type: 'number',
                exclusiveMinimum: 0,
                description: 'Only with CASH. Not validated until the courier confirms the price',
              },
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
                enum: [...ORDER_STATUS_VALUES],
              },
              expectedVersion: { type: 'integer' },
            },
            required: ['toStatus', 'expectedVersion'],
          },
          UpdateEstimatedDeliveryRequest: {
            type: 'object',
            properties: {
              estimatedDeliveryAt: {
                type: 'string',
                format: 'date-time',
                description:
                  'Must include a UTC offset and be later than the current time; responses use UTC with a Z suffix',
              },
              expectedVersion: { type: 'integer', minimum: 0 },
            },
            required: ['estimatedDeliveryAt', 'expectedVersion'],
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
        '/orders/status-contract': {
          get: {
            summary: 'Get the versioned order status contract',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            responses: {
              '200': {
                description: 'Canonical statuses, workflows, visual timelines and localized labels',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/OrderStatusContract' },
                  },
                },
              },
              '403': { description: 'Missing orders:read permission' },
            },
          },
        },
        '/courier-offers/current': {
          get: {
            summary: 'Get the authenticated courier current pending offer',
            security: [{ bearerAuth: [] }],
            tags: ['Courier offers'],
            responses: {
              '200': {
                description: 'Current non-expired offer or null, plus authoritative server time',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/CurrentCourierOfferResponse' },
                  },
                },
              },
              '403': { description: 'Actor is not a courier' },
            },
          },
        },
        '/courier-offers/{offerId}/accept': {
          post: {
            summary: 'Accept a pending courier offer and atomically assign its order',
            security: [{ bearerAuth: [] }],
            tags: ['Courier offers'],
            parameters: [
              {
                name: 'offerId',
                in: 'path',
                required: true,
                schema: { type: 'integer', format: 'int32' },
              },
            ],
            responses: {
              '200': {
                description: 'Order assigned to the authenticated courier',
                content: {
                  'application/json': { schema: { $ref: '#/components/schemas/Order' } },
                },
              },
              '403': { description: 'Offer belongs to another courier' },
              '404': { description: 'Offer not found' },
              '409': { description: 'Offer expired/closed or order already assigned' },
            },
          },
        },
        '/courier-offers/{offerId}/reject': {
          post: {
            summary: 'Reject a pending courier offer and immediately continue the cycle',
            security: [{ bearerAuth: [] }],
            tags: ['Courier offers'],
            parameters: [
              {
                name: 'offerId',
                in: 'path',
                required: true,
                schema: { type: 'integer', format: 'int32' },
              },
            ],
            responses: {
              '200': {
                description: 'Offer rejected',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/CourierOfferStatusResponse' },
                  },
                },
              },
              '403': { description: 'Offer belongs to another courier' },
              '404': { description: 'Offer not found' },
              '409': { description: 'Offer expired or already closed' },
            },
          },
        },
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
                description: 'Incompatible fulfillment',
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
                  'Custom delivery order created; courier offers start after automatic confirmation',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Order' },
                  },
                },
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
        '/orders/custom/quote': {
          post: {
            summary: 'Estimate the delivery cost of a custom (errand) order',
            description:
              'Returns the same estimate that POST /orders/custom stores as estimatedDeliveryCost (base cost + straight-line km). The final price is still confirmed by the courier.',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      origin: { $ref: '#/components/schemas/CustomOrderLocation' },
                      destination: { $ref: '#/components/schemas/CustomOrderLocation' },
                    },
                    required: ['origin', 'destination'],
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'Estimate',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        estimatedDeliveryCost: { type: 'number', example: 23042 },
                        distanceKm: { type: 'number', example: 7.2 },
                        currency: { type: 'string', example: 'PYG' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        '/orders/{orderId}/cancel': {
          post: {
            summary: 'Cancel an order as its customer',
            description:
              'The customer who placed the order can cancel it while it is still PLACED (before the merchant confirms it).',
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
                  schema: {
                    type: 'object',
                    properties: { expectedVersion: { type: 'integer', minimum: 0 } },
                    required: ['expectedVersion'],
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'Order canceled',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Order' },
                  },
                },
              },
              '403': {
                description: 'The caller is not the customer of the order',
              },
              '409': {
                description: 'Order already confirmed by the merchant, or version conflict',
              },
            },
          },
        },
        '/orders/{orderId}/messages': {
          get: {
            summary: 'List operational messages for the order customer',
            description:
              'Only the customer who owns the order can read this chronological, read-only history. Use cursor and limit for pagination.',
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
                name: 'limit',
                in: 'query',
                required: false,
                schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
              },
              {
                name: 'cursor',
                in: 'query',
                required: false,
                schema: { type: 'integer', format: 'int32', minimum: 1 },
              },
            ],
            responses: {
              '200': {
                description: 'Chronological operational message history',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/OperationalMessagesListResponse' },
                  },
                },
              },
              '400': { description: 'Invalid or unrelated cursor' },
              '403': { description: 'Only the order customer can read messages' },
              '404': { description: 'Order not found' },
            },
          },
          post: {
            summary: 'Send an operational message to the customer',
            description:
              'Only the courier assigned to the order can send messages while the order is ASSIGNED or PICKED_UP. Customers cannot reply in this version.',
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
                  schema: { $ref: '#/components/schemas/SendOperationalMessageRequest' },
                },
              },
            },
            responses: {
              '201': {
                description: 'Operational message stored',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/OperationalMessageResponse' },
                  },
                },
              },
              '400': { description: 'Invalid message type or text' },
              '403': { description: 'Courier is not assigned to the order' },
              '404': { description: 'Order not found' },
              '409': { description: 'Order is not an active delivery' },
            },
          },
        },
        '/orders/{orderId}/estimated-delivery': {
          patch: {
            summary: 'Update the estimated delivery time for the complete order',
            description:
              'Allowed for admins, the owning merchant, and the courier assigned to an active order.',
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
                  schema: { $ref: '#/components/schemas/UpdateEstimatedDeliveryRequest' },
                },
              },
            },
            responses: {
              '200': {
                description: 'Estimated delivery updated',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Order' },
                  },
                },
              },
              '400': { description: 'Invalid or past date' },
              '403': { description: 'Actor cannot update this order' },
              '409': { description: 'Version conflict or final order status' },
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
