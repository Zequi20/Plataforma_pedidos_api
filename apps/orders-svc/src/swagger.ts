import swaggerJsdoc from 'swagger-jsdoc';
import { applyRfc9457ToOpenApi, ORDER_STATUS_VALUES } from '@apipedidos/shared';

import { env } from './env';
import { logisticsOpenApiPaths, logisticsOpenApiSchemas } from './logistics-swagger';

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
            description:
              'Requested line. unitPrice is the price the customer saw: it is compared with the catalog (409 ORDER_AMOUNTS_CHANGED), never used as the price.',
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
          OrderLine: {
            type: 'object',
            description:
              'Stored line snapshot. A line keeps the price it was ordered at; units added later at another price form a new line. Lines created before this contract have type/fulfillmentMode/serviceAttributes null and lineId = position.',
            properties: {
              lineId: { type: 'integer', minimum: 1 },
              productId: { type: 'integer', format: 'int32' },
              sku: { type: 'string', nullable: true },
              name: { type: 'string' },
              quantity: { type: 'integer' },
              unitPrice: { type: 'number' },
              lineTotal: { type: 'string', nullable: true, description: 'unitPrice × quantity' },
              type: { type: 'string', enum: ['PRODUCT', 'SERVICE'], nullable: true },
              fulfillmentMode: {
                type: 'string',
                enum: ['DELIVERY', 'PICKUP', 'BOTH'],
                nullable: true,
                description: 'Catalog fulfillment mode when the line was ordered',
              },
              serviceAttributes: {
                type: 'object',
                nullable: true,
                description:
                  'Copied from SERVICE metadata. Informative only: no appointment or capacity is reserved.',
                properties: {
                  durationMinutes: { type: 'integer' },
                  requiresAppointment: { type: 'boolean' },
                },
              },
            },
            required: ['lineId', 'productId', 'name', 'quantity', 'unitPrice', 'lineTotal', 'type'],
          },
          AcceptedAmounts: {
            type: 'object',
            description:
              'Amounts the customer accepted. Each field present must equal the current quote or the request fails with 409 ORDER_AMOUNTS_CHANGED; nothing is created or changed.',
            properties: {
              subtotal: { type: 'number', minimum: 0 },
              deliveryFee: { type: 'number', minimum: 0 },
              total: { type: 'number', minimum: 0 },
              currency: { type: 'string', minLength: 3, maxLength: 3 },
            },
          },
          CatalogQuoteRequest: {
            type: 'object',
            properties: {
              merchantId: { type: 'integer', format: 'int32' },
              fulfillmentType: {
                type: 'string',
                enum: ['DELIVERY', 'PICKUP'],
                default: 'DELIVERY',
              },
              currency: { type: 'string', minLength: 3, maxLength: 3 },
              items: { type: 'array', items: { $ref: '#/components/schemas/OrderItem' } },
            },
            required: ['merchantId', 'items'],
          },
          CatalogQuote: {
            type: 'object',
            description:
              'Authoritative amounts for a catalog order. It is not persisted and reserves nothing; send its total back as acceptedAmounts when creating the order.',
            properties: {
              merchantId: { type: 'integer' },
              fulfillmentType: { type: 'string', enum: ['DELIVERY', 'PICKUP'] },
              currency: { type: 'string' },
              lines: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    productId: { type: 'integer' },
                    sku: { type: 'string' },
                    name: { type: 'string' },
                    type: { type: 'string', enum: ['PRODUCT', 'SERVICE'] },
                    fulfillmentMode: {
                      type: 'string',
                      enum: ['DELIVERY', 'PICKUP', 'BOTH'],
                      nullable: true,
                    },
                    quantity: { type: 'integer' },
                    unitPrice: { type: 'number' },
                    lineTotal: { type: 'string' },
                  },
                },
              },
              subtotal: { type: 'string' },
              deliveryFee: { type: 'string', description: '0 for PICKUP' },
              total: { type: 'string' },
              stockReservation: {
                type: 'string',
                enum: ['NONE'],
                description: 'Availability is a catalog status; no stock or capacity is reserved',
              },
              quotedAt: { type: 'string', format: 'date-time' },
            },
            required: [
              'merchantId',
              'fulfillmentType',
              'currency',
              'lines',
              'subtotal',
              'deliveryFee',
              'total',
              'stockReservation',
            ],
          },
          AmountsChangedProblem: {
            type: 'object',
            description:
              '409 ORDER_AMOUNTS_CHANGED. Keep the cart, show `quote` (creation) or `preview` (addition) and ask the customer to accept the new amounts.',
            properties: {
              type: { type: 'string', example: 'urn:y4pido:problem:order-amounts-changed' },
              title: { type: 'string', example: 'Order amounts changed' },
              code: { type: 'string', enum: ['ORDER_AMOUNTS_CHANGED'] },
              changes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    field: {
                      type: 'string',
                      enum: ['unitPrice', 'subtotal', 'deliveryFee', 'total', 'currency'],
                    },
                    productId: { type: 'integer' },
                    accepted: { type: 'string' },
                    current: { type: 'string' },
                  },
                },
              },
              quote: { $ref: '#/components/schemas/CatalogQuote' },
              preview: {
                type: 'object',
                description:
                  'Item additions: resulting subtotal, deliveryFee, total and added lines',
              },
              deliveryFee: { type: 'number', description: 'Legacy: current delivery fee' },
            },
          },
          UpdatePaymentRequest: {
            type: 'object',
            properties: {
              expectedVersion: { type: 'integer', minimum: 0 },
              paymentMethod: { type: 'string', enum: ['CASH', 'TRANSFER'] },
              cashAmount: {
                type: 'number',
                exclusiveMinimum: 0,
                description: 'Only with CASH; must cover the current total when it is known',
              },
            },
            required: ['expectedVersion', 'paymentMethod'],
          },
          CourierDailySummary: {
            type: 'object',
            description:
              'Figures for one civil day in BUSINESS_TIME_ZONE (default America/Asuncion), from every DELIVERED transition of the courier in that day. Amounts are never mixed across currencies.',
            properties: {
              courierId: { type: 'integer' },
              date: { type: 'string', format: 'date' },
              timeZone: { type: 'string', example: 'America/Asuncion' },
              from: { type: 'string', format: 'date-time' },
              to: { type: 'string', format: 'date-time' },
              deliveredCount: { type: 'integer' },
              byCurrency: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    currency: { type: 'string' },
                    deliveredCount: { type: 'integer' },
                    orderTotal: {
                      type: 'string',
                      description: 'Purchase + fee charged to customers; not courier income',
                    },
                    ordersWithoutTotal: { type: 'integer' },
                    deliveryFeeTotal: {
                      type: 'string',
                      description: 'Catalog delivery fees charged to customers',
                    },
                    deliveryFeeUnknownCount: {
                      type: 'integer',
                      description: 'Custom or legacy deliveries without a separate fee',
                    },
                  },
                },
              },
              courierEarnings: {
                type: 'object',
                description:
                  'Courier remuneration is not tracked for now (business decision). The amount is null, never zero or the order total.',
                properties: {
                  status: { type: 'string', enum: ['NOT_TRACKED'] },
                  amount: { type: 'string', nullable: true },
                },
              },
            },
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
                items: { $ref: '#/components/schemas/OrderLine' },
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
              paymentStatus: {
                type: 'string',
                enum: [
                  'NOT_SPECIFIED',
                  'TRANSFER_SELECTED',
                  'CASH_AMOUNT_NOT_DECLARED',
                  'CASH_AWAITING_TOTAL',
                  'CASH_COVERED',
                  'CASH_AMOUNT_PENDING',
                ],
                description:
                  'Derived; it never means money was received. TRANSFER_SELECTED is the chosen method, not a bank confirmation. CASH_AMOUNT_PENDING: the total grew above the declared cash; PICKED_UP (or DELIVERED for pickup) is blocked with 409 PAYMENT_UPDATE_REQUIRED until the customer updates the payment.',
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
              'paymentStatus',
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
              acceptedAmounts: { $ref: '#/components/schemas/AcceptedAmounts' },
              deliveryFee: {
                type: 'number',
                minimum: 0,
                deprecated: true,
                description:
                  'Legacy alias of acceptedAmounts.deliveryFee. A mismatch fails with 409 ORDER_AMOUNTS_CHANGED; `deliveryFee` in the problem keeps the current value',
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
              currency: {
                type: 'string',
                minLength: 3,
                maxLength: 3,
                default: 'PYG',
                description:
                  'Y4pido operates only in PYG; any other value fails with 409 CURRENCY_NOT_SUPPORTED',
              },
              paymentMethod: { type: 'string', enum: ['CASH', 'TRANSFER'] },
              cashAmount: {
                type: 'number',
                exclusiveMinimum: 0,
                description:
                  'Only with CASH. If the confirmed price exceeds it, paymentStatus becomes CASH_AMOUNT_PENDING',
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
              acceptedAmounts: {
                type: 'object',
                description:
                  'Resulting total the actor accepted (409 ORDER_AMOUNTS_CHANGED with `preview` otherwise)',
                properties: {
                  total: { type: 'number', minimum: 0 },
                  currency: { type: 'string', minLength: 3, maxLength: 3 },
                },
              },
              paymentMethod: {
                type: 'string',
                enum: ['CASH', 'TRANSFER'],
                description: 'Customer only: new payment for the resulting total',
              },
              cashAmount: { type: 'number', exclusiveMinimum: 0 },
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
              nextCursor: {
                type: 'string',
                nullable: true,
                description: 'Opaque cursor for the next page; null on the last page',
              },
              hasMore: { type: 'boolean' },
              cursor: {
                type: 'integer',
                format: 'int32',
                nullable: true,
                deprecated: true,
                description: 'Legacy: id of the last order when another page exists',
              },
              summary: {
                type: 'object',
                description: 'Present for courier-scoped requests',
                properties: {
                  available: { type: 'boolean' },
                  isOnline: { type: 'boolean' },
                  todayDeliveries: {
                    type: 'integer',
                    description:
                      'Every delivery of the current civil day (BUSINESS_TIME_ZONE), independent of the page',
                  },
                  todayEarnings: {
                    type: 'number',
                    nullable: true,
                    description:
                      'Always null: courier remuneration is not tracked for now. Hide it instead of showing 0',
                  },
                  todayEarningsStatus: { type: 'string', enum: ['NOT_TRACKED'] },
                  currency: {
                    type: 'string',
                    nullable: true,
                    description: 'Only when every delivery of the day used one currency',
                  },
                  today: { $ref: '#/components/schemas/CourierDailySummary' },
                },
                required: ['available', 'isOnline'],
              },
            },
            required: ['data', 'nextCursor', 'hasMore', 'cursor'],
          },
          ...logisticsOpenApiSchemas,
        },
      },
      paths: {
        ...logisticsOpenApiPaths,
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
              '400': { description: 'Cash amount too low (CASH_AMOUNT_TOO_LOW)' },
              '409': {
                description:
                  'ORDER_AMOUNTS_CHANGED (accepted prices, fee, total or currency differ: nothing is created), MERCHANT_CLOSED / MERCHANT_NOT_FOUND (delivery and pickup), FULFILLMENT_TYPE_NOT_ALLOWED / FULFILLMENT_TYPES_INCOMPATIBLE / PRODUCT_FULFILLMENT_MODE_INVALID, CURRENCY_NOT_SUPPORTED (Y4pido operates only in PYG; items stored in another currency cannot be ordered), CART_PRODUCTS_UNAVAILABLE, or an idempotency conflict',
                content: {
                  'application/problem+json': {
                    schema: { $ref: '#/components/schemas/AmountsChangedProblem' },
                  },
                },
              },
              '428': {
                description:
                  'ACCEPTED_AMOUNTS_REQUIRED when ORDERS_REQUIRE_ACCEPTED_AMOUNTS=true and acceptedAmounts.total is missing; the problem carries `quote`',
              },
              '502': {
                description: 'Auth or catalog service failed; the merchant is never assumed open',
              },
              '503': { description: 'Auth or catalog service unavailable' },
            },
          },
          get: {
            summary: 'List orders by role scope',
            description:
              'Pages are ordered by createdAt DESC, id DESC with an opaque cursor, stable under inserts and status changes. The owner/role scope is applied on every page. Use scope=active to load every active order regardless of history size.',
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
                name: 'scope',
                in: 'query',
                schema: { type: 'string', enum: ['active', 'history', 'all'], default: 'all' },
                description: 'active: not DELIVERED/CANCELED; history: DELIVERED/CANCELED',
              },
              {
                name: 'cursor',
                in: 'query',
                schema: { type: 'string', maxLength: 512 },
                description:
                  'nextCursor from the previous page. A numeric id (legacy `cursor`) is accepted when it belongs to the same scope; otherwise 400 INVALID_CURSOR',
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
        '/orders/quote': {
          post: {
            summary: 'Authoritative quote for a catalog order',
            description:
              'Checks the merchant is open (delivery and pickup), item availability, fulfillment compatibility and currency, and returns catalog prices, delivery fee and total. Nothing is stored or reserved.',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/CatalogQuoteRequest' },
                },
              },
            },
            responses: {
              '200': {
                description: 'Current quote',
                content: {
                  'application/json': { schema: { $ref: '#/components/schemas/CatalogQuote' } },
                },
              },
              '409': {
                description:
                  'MERCHANT_CLOSED, MERCHANT_NOT_FOUND, CART_PRODUCTS_UNAVAILABLE, fulfillment or currency conflicts',
              },
            },
          },
        },
        '/orders/courier/daily-summary': {
          get: {
            summary: 'Courier figures for one civil day',
            security: [{ bearerAuth: [] }],
            tags: ['Orders'],
            parameters: [
              {
                name: 'date',
                in: 'query',
                schema: { type: 'string', format: 'date' },
                description: 'Civil date in BUSINESS_TIME_ZONE; defaults to today there',
              },
              {
                name: 'courierId',
                in: 'query',
                schema: { type: 'integer' },
                description: 'Admins only; couriers always read their own figures',
              },
            ],
            responses: {
              '200': {
                description: 'Daily figures',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/CourierDailySummary' },
                  },
                },
              },
              '403': { description: 'Not a courier/admin, or another courier' },
            },
          },
        },
        '/orders/{orderId}/payment': {
          patch: {
            summary: 'Customer updates the payment of an order before handover',
            description:
              'Allowed for the customer (or an admin) while PLACED, CONFIRMED or ASSIGNED. Resolves CASH_AMOUNT_PENDING; publishes orders.order.payment_updated. The cash must cover the current total.',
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
                  schema: { $ref: '#/components/schemas/UpdatePaymentRequest' },
                },
              },
            },
            responses: {
              '200': {
                description: 'Order with the updated payment',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
              },
              '400': { description: 'CASH_AMOUNT_TOO_LOW' },
              '403': { description: 'Not the customer of the order' },
              '409': {
                description: 'Version conflict or PAYMENT_NOT_UPDATABLE (already handed over)',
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
            description:
              'Items can only be added while the order is PLACED or CONFIRMED. Added units are priced by the catalog now; existing lines keep their price (a different price creates a new line). The delivery fee does not change. A customer whose declared cash no longer covers the total must send a new payment (400 CASH_AMOUNT_TOO_LOW otherwise); when the merchant or an admin adds items the order stays CASH_AMOUNT_PENDING until the customer updates it.',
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
              '400': { description: 'CASH_AMOUNT_TOO_LOW' },
              '409': {
                description:
                  'Version conflict, order no longer PLACED/CONFIRMED, ORDER_AMOUNTS_CHANGED (with `preview`), fulfillment or availability conflicts',
              },
              '428': {
                description:
                  'ACCEPTED_AMOUNTS_REQUIRED (with `preview`) when the rollout flag is on',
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
