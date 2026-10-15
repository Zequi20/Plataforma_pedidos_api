import { createHash } from 'node:crypto';

import type { Express, Request, RequestHandler } from 'express';
import { Router } from 'express';
import {
  OperationalMessageType,
  OrderFulfillmentType,
  OrderStatus,
  OrderType,
  PaymentMethod,
  type PrismaClient,
} from '#prisma/client';
import type { Redis } from 'ioredis';
import {
  orderStatusContractPayload,
  ORDER_STATUS_CONTRACT_VERSION,
  type Logger,
} from '@apipedidos/shared';
import { z } from 'zod';

import { HttpError, type AuthenticatedUser } from '@apipedidos/shared';

import { env } from '../env';
import { namespacedIdempotencyKey } from '../infra/idempotency-store';
import { ensurePermission } from '../middleware/ensure-permission';
import { createRateLimiter } from '../middleware/rate-limit';
import {
  presentOrder,
  presentOrders,
  type OrderReferenceLookup,
} from '../modules/orders/order-presenter';
import {
  presentCourierOffer,
  presentCurrentCourierOffer,
} from '../modules/orders/courier-offer-presenter';
import {
  type AddOrderItemsInput,
  OrderService,
  type AssignCourierInput,
  type ConfirmCustomPriceInput,
  type CourierOfferResponseInput,
  type CreateCustomOrderInput,
  type CreateOrderInput,
  type ListOperationalMessagesInput,
  type ListOrdersFilters,
  type OrderItemInput,
  type OrderPaymentInput,
  type OrderWithHistory,
  type SendOperationalMessageInput,
  type UpdateEstimatedDeliveryInput,
  type UpdateStatusInput,
} from '../modules/orders/order-service';
import {
  loadCatalogAutomaticAssignmentContext,
  loadOperationalCourierCandidates,
} from '../modules/orders/automatic-assignment-context';
import type { AuthClient } from '../modules/auth/auth-client';
import {
  estimateCustomDeliveryCost,
  quoteCustomDelivery,
} from '../modules/orders/custom-delivery-pricing';
import { unavailableCatalogItemsError } from '../modules/orders/order-errors';
import {
  assertOrderFulfillmentCompatibility,
  requiresAutomaticCourierAssignment,
} from '../modules/orders/order-fulfillment';
import {
  isProductPurchasable,
  type ProductSnapshot,
  type ProductsClient,
} from '../modules/products/products-client';
import { CourierLocationService } from '../modules/tracking/courier-location-service';
import type { OrdersGateway } from '../ws/orders-gateway';
import { presentOperationalMessage } from '../modules/orders/operational-message-presenter';

interface OrdersDependencies {
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
  gateway: OrdersGateway;
  authenticate: RequestHandler;
  productsClient: ProductsClient;
  authClient: AuthClient;
  orderService?: OrderService;
}

const orderItemSchema = z.object({
  productId: z.coerce.number().int().positive(),
  sku: z.string().min(1).max(120).optional(),
  name: z.string().min(1).max(255).optional(),
  quantity: z.coerce.number().int().positive(),
  unitPrice: z.coerce.number().positive().optional(),
});

const paymentFields = {
  paymentMethod: z.nativeEnum(PaymentMethod).optional(),
  cashAmount: z.coerce.number().positive().optional(),
};

const refinePayment = (
  value: { paymentMethod?: PaymentMethod; cashAmount?: number },
  ctx: z.RefinementCtx,
): void => {
  if (value.cashAmount !== undefined && value.paymentMethod !== PaymentMethod.CASH) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cashAmount'],
      message: 'cashAmount is only allowed for CASH payments',
    });
  }
};

const numericIdSchema = z
  .union([z.coerce.number().int().positive(), z.string().regex(/^\d+$/)])
  .transform(value => Number(value));

const createOrderSchema = z
  .object({
    merchantId: numericIdSchema,
    fulfillmentType: z.nativeEnum(OrderFulfillmentType).default(OrderFulfillmentType.DELIVERY),
    address: z.string().max(1024).optional(),
    addressReference: z.string().trim().min(1).max(255).optional(),
    deliveryLocation: z
      .object({
        latitude: z.coerce.number().min(-90).max(90),
        longitude: z.coerce.number().min(-180).max(180),
      })
      .optional(),
    contactPhone: z.string().trim().min(6).max(30).optional(),
    ...paymentFields,
    items: z.array(orderItemSchema).min(1),
    // Fee the app showed to the customer; a mismatch is rejected so the total never surprises.
    deliveryFee: z.coerce.number().nonnegative().optional(),
    currency: z.string().length(3).optional(),
    notes: z.string().max(1000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.fulfillmentType === OrderFulfillmentType.DELIVERY && !value.address?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['address'],
        message: 'Address is required for delivery orders',
      });
    }

    refinePayment(value, ctx);
  });

const customLocationSchema = z.object({
  address: z.string().trim().min(1).max(1024).optional(),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
});

const createCustomOrderSchema = z
  .object({
    origin: customLocationSchema.extend({
      label: z.string().trim().min(1).max(255),
    }),
    productDescription: z.string().trim().min(1).max(2000),
    destination: customLocationSchema,
    notes: z.string().trim().max(1000).optional(),
    contactPhone: z.string().trim().min(6).max(30),
    currency: z.string().length(3).optional(),
    ...paymentFields,
  })
  .superRefine(refinePayment);

const quoteCustomOrderSchema = z.object({
  origin: customLocationSchema,
  destination: customLocationSchema,
});

const assignCourierSchema = z.object({
  courierId: numericIdSchema,
  expectedVersion: z.number().int().nonnegative(),
});

const updateStatusSchema = z.object({
  toStatus: z.nativeEnum(OrderStatus),
  expectedVersion: z.number().int().nonnegative(),
});

const cancelOrderSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
});

const updateEstimatedDeliverySchema = z.object({
  estimatedDeliveryAt: z
    .string()
    .datetime({ offset: true })
    .transform(value => new Date(value)),
  expectedVersion: z.number().int().nonnegative(),
});

const confirmCustomPriceSchema = z.object({
  total: z.coerce.number().positive(),
  expectedVersion: z.number().int().nonnegative(),
});

const addOrderItemsSchema = z.object({
  items: z.array(orderItemSchema).min(1),
  expectedVersion: z.number().int().nonnegative(),
});

const courierLocationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyMeters: z.number().nonnegative().max(10_000).optional(),
  heading: z.number().min(0).lt(360).optional(),
  speedMetersPerSecond: z.number().nonnegative().max(150).optional(),
  capturedAt: z
    .string()
    .datetime({ offset: true })
    .transform(value => new Date(value)),
});

const operationalMessageSchema = z
  .object({
    type: z.nativeEnum(OperationalMessageType),
    text: z.string().trim().max(300).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.type === OperationalMessageType.OTHER && !value.text) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['text'],
        message: 'Text is required for OTHER messages',
      });
    }

    if (value.type !== OperationalMessageType.OTHER && value.text !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['text'],
        message: 'Text is only allowed for OTHER messages',
      });
    }
  });

const listOperationalMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: numericIdSchema.optional(),
});

const listOrdersQuerySchema = z.object({
  status: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform(value => {
      if (!value) return undefined;
      const list = Array.isArray(value) ? value : value.split(',');
      const normalized = list.map(status => status.trim().toUpperCase()).filter(Boolean);

      const valid = normalized.filter(status =>
        Object.values(OrderStatus).includes(status as OrderStatus),
      ) as OrderStatus[];

      if (valid.length === 0) {
        return undefined;
      }
      return valid;
    }),
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: numericIdSchema.optional(),
  roleScope: z.enum(['customer', 'merchant', 'courier', 'admin']).optional(),
});

type OrderExpandField = 'customer' | 'merchant' | 'courier';

const orderExpandFields = new Set<OrderExpandField>(['customer', 'merchant', 'courier']);

const parseOrderExpand = (value: unknown): Set<OrderExpandField> => {
  if (!value) {
    return new Set<OrderExpandField>();
  }

  const rawValues = Array.isArray(value) ? value : String(value).split(',');
  const expanded = new Set<OrderExpandField>();

  for (const raw of rawValues) {
    const normalized = String(raw).trim().toLowerCase();
    if (orderExpandFields.has(normalized as OrderExpandField)) {
      expanded.add(normalized as OrderExpandField);
    }
  }

  return expanded;
};

type OrderItemRequest = z.infer<typeof orderItemSchema>;
type CreateOrderBody = z.infer<typeof createOrderSchema>;
type CreateCustomOrderBody = z.infer<typeof createCustomOrderSchema>;
type OperationalMessageBody = z.infer<typeof operationalMessageSchema>;
type ListOperationalMessagesQuery = z.infer<typeof listOperationalMessagesQuerySchema>;

type AsyncRequestHandler = (...args: Parameters<RequestHandler>) => Promise<void>;

const wrapAsync = (handler: AsyncRequestHandler): RequestHandler => {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
};

type RequestWithMaybeUser = Request & { user?: unknown };

const isAuthenticatedUser = (value: unknown): value is AuthenticatedUser => {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<AuthenticatedUser>;
  return typeof candidate.id === 'number' && Array.isArray(candidate.roles);
};

const requireActor = (req: RequestWithMaybeUser): AuthenticatedUser => {
  const actor = req.user;
  if (isAuthenticatedUser(actor)) {
    return actor;
  }

  throw new HttpError(401, {
    title: 'Unauthorized',
    detail: 'User session missing',
  });
};

const requireOrderId = (params: { orderId?: string }): number => {
  if (!params.orderId) {
    throw new HttpError(400, {
      title: 'Invalid request',
      detail: 'Order identifier is required',
    });
  }

  return numericIdSchema.parse(params.orderId);
};

const requireOfferId = (params: { offerId?: string }): number => {
  if (!params.offerId) {
    throw new HttpError(400, {
      title: 'Invalid request',
      detail: 'Courier offer identifier is required',
    });
  }

  return numericIdSchema.parse(params.offerId);
};

const toCourierOfferResponseInput = (
  offerId: number,
  actor: AuthenticatedUser,
): CourierOfferResponseInput => {
  return {
    offerId,
    actorId: actor.id,
    courierId: requireCourierId(actor),
  };
};

const requireCourierId = (actor: AuthenticatedUser): number => {
  if (!actor.roles.includes('COURIER') || !actor.courierId) {
    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Only couriers can access courier offers',
    });
  }

  return actor.courierId;
};

const persistIdempotencyRecord = async (
  prisma: PrismaClient,
  key: string | undefined,
  requestBody: unknown,
  responseBody: unknown,
  statusCode: number,
): Promise<void> => {
  if (!key) {
    return;
  }

  const sanitized = key.trim();
  if (!sanitized) {
    return;
  }

  const namespacedKey = namespacedIdempotencyKey(sanitized);
  const requestHash = createHash('sha256')
    .update(JSON.stringify(requestBody ?? {}))
    .digest('hex');
  const bodyString = JSON.stringify(responseBody);
  const headers = {
    'content-type': 'application/json; charset=utf-8',
  } satisfies Record<string, string>;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  await prisma.idempotencyKey.upsert({
    where: { key: namespacedKey },
    update: {
      requestHash,
      responseBody: bodyString,
      responseHeaders: headers,
      isBase64Encoded: false,
      statusCode,
      expiresAt,
    },
    create: {
      key: namespacedKey,
      requestHash,
      responseBody: bodyString,
      responseHeaders: headers,
      isBase64Encoded: false,
      statusCode,
      expiresAt,
    },
  });
};

const normalizeCurrency = (currency?: string): string | undefined => {
  if (!currency) return undefined;
  const trimmed = currency.trim();
  return trimmed ? trimmed.toUpperCase() : undefined;
};

const normalizeAddress = (address?: string): string | null => {
  if (!address) return null;
  const trimmed = address.trim();
  return trimmed ? trimmed : null;
};

const buildReferenceMap = <T extends { id: number }>(items: T[]): Record<number, T> => {
  return items.reduce(
    (acc, item) => {
      acc[item.id] = item;
      return acc;
    },
    {} as Record<number, T>,
  );
};

const resolveOrderReferences = async (
  orders: OrderWithHistory[],
  expand: Set<OrderExpandField>,
  authClient: AuthClient,
): Promise<OrderReferenceLookup | undefined> => {
  if (expand.size === 0) {
    return undefined;
  }

  const includeUsers = expand.has('customer');
  const includeMerchants = expand.has('merchant');
  const includeCouriers = expand.has('courier');

  const userIds = new Set<number>();
  const merchantIds = new Set<number>();
  const courierIds = new Set<number>();

  for (const order of orders) {
    if (includeUsers) {
      userIds.add(order.customerId);
      for (const history of order.statusHistory) {
        userIds.add(history.changedBy);
      }
    }

    if (includeMerchants) {
      if (order.merchantId) {
        merchantIds.add(order.merchantId);
      }
    }

    if (includeCouriers && order.courierId) {
      courierIds.add(order.courierId);
    }
  }

  if (
    (!includeUsers || userIds.size === 0) &&
    (!includeMerchants || merchantIds.size === 0) &&
    (!includeCouriers || courierIds.size === 0)
  ) {
    return undefined;
  }

  const lookup = await authClient.lookupReferences({
    userIds: includeUsers ? Array.from(userIds) : undefined,
    merchantIds: includeMerchants ? Array.from(merchantIds) : undefined,
    courierIds: includeCouriers ? Array.from(courierIds) : undefined,
  });

  const references: OrderReferenceLookup = {};

  if (includeUsers) {
    references.users = buildReferenceMap(lookup.users);
  }

  if (includeMerchants) {
    references.merchants = buildReferenceMap(lookup.merchants);
  }

  if (includeCouriers) {
    references.couriers = buildReferenceMap(lookup.couriers);
  }

  return references;
};

const assertMerchantScopeForOrder = (actor: AuthenticatedUser, merchantId: number): void => {
  if (!actor.roles.includes('MERCHANT') || actor.roles.includes('ADMIN')) {
    return;
  }

  if (!actor.merchantId) {
    throw new HttpError(400, {
      title: 'Merchant scope unavailable',
      detail: 'Merchant identifier missing from session',
    });
  }

  if (actor.merchantId !== merchantId) {
    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Cannot create orders for another merchant',
    });
  }
};

const assertOrderDeleteAccess = (
  actor: AuthenticatedUser,
  order: { merchantId: number | null },
): void => {
  if (actor.roles.includes('ADMIN')) {
    return;
  }

  if (!actor.roles.includes('MERCHANT')) {
    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Only merchants or admins can delete orders',
    });
  }

  if (!actor.merchantId) {
    throw new HttpError(400, {
      title: 'Merchant scope unavailable',
      detail: 'Merchant identifier missing from session',
    });
  }

  if (actor.merchantId !== order.merchantId) {
    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Cannot delete orders for another merchant',
    });
  }
};

const assertOrderItemsUpdateAccess = (
  actor: AuthenticatedUser,
  order: { customerId: number; merchantId: number | null },
): void => {
  if (actor.roles.includes('ADMIN')) {
    return;
  }

  if (actor.roles.includes('CUSTOMER') && actor.id === order.customerId) {
    return;
  }

  if (actor.roles.includes('MERCHANT') && actor.merchantId === order.merchantId) {
    return;
  }

  throw new HttpError(403, {
    title: 'Forbidden',
    detail: 'Cannot update items for this order',
  });
};

const pricesMatch = (candidate: number | undefined, expected: number): boolean => {
  if (candidate === undefined) return true;
  return Math.abs(candidate - expected) < 0.0001;
};

const loadProductsById = async (
  items: OrderItemRequest[],
  productsClient: ProductsClient,
  authorization: string,
): Promise<Map<number, ProductSnapshot>> => {
  const ids = Array.from(new Set(items.map(item => item.productId)));
  const results = await Promise.all(
    ids.map(async id => ({
      id,
      product: await productsClient.getProductById(id, authorization),
    })),
  );

  const missing = results.filter(result => !result.product).map(result => result.id);
  if (missing.length > 0) {
    throw unavailableCatalogItemsError(
      missing.map(productId => ({ productId, availabilityStatus: 'NOT_FOUND' })),
    );
  }

  return new Map(results.map(result => [result.id, result.product!] as const));
};

const readOrderItemProductIds = (items: unknown): number[] => {
  if (!Array.isArray(items)) {
    return [];
  }

  return items.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return [];
    }

    const productId = Number((item as Record<string, unknown>).productId);
    return Number.isInteger(productId) && productId > 0 ? [productId] : [];
  });
};

const buildValidatedOrderItems = async (
  items: OrderItemRequest[],
  merchantId: number,
  currency: string | undefined,
  productsClient: ProductsClient,
  authorization: string,
): Promise<{ items: OrderItemInput[]; currency: string; products: ProductSnapshot[] }> => {
  const productMap = await loadProductsById(items, productsClient, authorization);

  const unavailable = Array.from(productMap.values()).filter(
    product => !isProductPurchasable(product),
  );
  if (unavailable.length > 0) {
    throw unavailableCatalogItemsError(
      unavailable.map(product => ({
        productId: product.id,
        name: product.name,
        availabilityStatus: product.availabilityStatus,
      })),
    );
  }

  const wrongMerchant = Array.from(productMap.values())
    .filter(product => product.merchantId !== merchantId)
    .map(product => product.id);
  if (wrongMerchant.length > 0) {
    throw new HttpError(409, {
      title: 'Invalid items',
      detail: `Catalog items do not belong to merchant ${merchantId}: ${wrongMerchant.join(', ')}`,
    });
  }

  const normalizedCurrency = normalizeCurrency(currency);
  const productCurrencies = Array.from(
    new Set(Array.from(productMap.values()).map(product => product.currency.toUpperCase())),
  );

  if (productCurrencies.length > 1) {
    throw new HttpError(409, {
      title: 'Mixed currency',
      detail: 'All order items must use the same currency',
    });
  }

  const resolvedCurrency = productCurrencies[0] ?? normalizedCurrency ?? 'PYG';

  if (normalizedCurrency && normalizedCurrency !== resolvedCurrency) {
    throw new HttpError(409, {
      title: 'Currency mismatch',
      detail: `Order currency ${normalizedCurrency} does not match catalog currency ${resolvedCurrency}`,
    });
  }

  const validatedItems = items.map(item => {
    const product = productMap.get(item.productId);
    if (!product) {
      throw new HttpError(409, {
        title: 'Invalid items',
        detail: `Catalog item ${item.productId} not found`,
      });
    }

    if (item.sku && item.sku !== product.sku) {
      throw new HttpError(409, {
        title: 'Invalid items',
        detail: `SKU mismatch for catalog item ${item.productId}`,
      });
    }

    if (item.name && item.name !== product.name) {
      throw new HttpError(409, {
        title: 'Invalid items',
        detail: `Name mismatch for catalog item ${item.productId}`,
      });
    }

    if (!pricesMatch(item.unitPrice, product.price)) {
      throw new HttpError(409, {
        title: 'Invalid items',
        detail: `Price mismatch for catalog item ${item.productId}`,
      });
    }

    return {
      productId: product.id,
      sku: product.sku,
      name: product.name,
      quantity: item.quantity,
      unitPrice: product.price,
    } satisfies OrderItemInput;
  });

  return {
    items: validatedItems,
    currency: resolvedCurrency,
    products: Array.from(productMap.values()),
  };
};

const toOrderPaymentInput = (body: {
  paymentMethod?: PaymentMethod;
  cashAmount?: number;
}): OrderPaymentInput | null =>
  body.paymentMethod ? { method: body.paymentMethod, cashAmount: body.cashAmount ?? null } : null;

const toCreateOrderInput = (
  body: CreateOrderBody,
  actor: AuthenticatedUser,
  items: OrderItemInput[],
  currency: string,
  autoConfirmOrders: boolean,
  deliveryFee: number,
  merchantUserId?: number,
): CreateOrderInput => ({
  merchantId: body.merchantId,
  ...(merchantUserId ? { merchantUserId } : {}),
  customerId: actor.id,
  autoConfirmOrders,
  fulfillmentType: body.fulfillmentType,
  address: normalizeAddress(body.address),
  addressReference: body.addressReference ?? null,
  deliveryLocation:
    body.fulfillmentType === OrderFulfillmentType.DELIVERY ? (body.deliveryLocation ?? null) : null,
  contactPhone: body.contactPhone ?? null,
  payment: toOrderPaymentInput(body),
  items,
  deliveryFee,
  currency,
  notes: body.notes ?? null,
  createdBy: actor.id,
});

const toCreateCustomOrderInput = (
  body: CreateCustomOrderBody,
  actor: AuthenticatedUser,
): CreateCustomOrderInput => ({
  customerId: actor.id,
  customRequest: {
    origin: body.origin,
    productDescription: body.productDescription,
    destination: body.destination,
    contactPhone: body.contactPhone,
  },
  estimatedDeliveryCost: estimateCustomDeliveryCost(body.origin, body.destination),
  payment: toOrderPaymentInput(body),
  currency: normalizeCurrency(body.currency),
  notes: body.notes ?? null,
  createdBy: actor.id,
});

const toAssignCourierInput = (
  orderId: number,
  body: z.infer<typeof assignCourierSchema>,
  actor: AuthenticatedUser,
  courierUserId: number,
): AssignCourierInput => ({
  orderId,
  courierId: body.courierId,
  courierUserId,
  assignedBy: actor.id,
  expectedVersion: body.expectedVersion,
  actorRoles: actor.roles,
  merchantId: actor.merchantId,
  actorId: actor.id,
  ...(actor.roles.includes('MERCHANT') && actor.merchantId ? { merchantUserId: actor.id } : {}),
});

const loadCourierDashboardSummary = async (
  authClient: AuthClient,
  courierId: number | undefined,
): Promise<{ available: boolean; isOnline: boolean } | undefined> => {
  if (!courierId) {
    return undefined;
  }

  const references = await authClient.lookupReferences({ courierIds: [courierId] });
  const courier = references.couriers.find(candidate => candidate.id === courierId);

  return {
    available: courier?.available === true,
    isOnline: courier?.isOnline === true,
  };
};

const toUpdateStatusInput = (
  orderId: number,
  body: z.infer<typeof updateStatusSchema>,
  actor: AuthenticatedUser,
): UpdateStatusInput => ({
  orderId,
  toStatus: body.toStatus,
  expectedVersion: body.expectedVersion,
  actorId: actor.id,
  actorRoles: actor.roles,
  merchantId: actor.merchantId,
  courierId: actor.courierId,
  ...(actor.roles.includes('MERCHANT') ? { merchantUserId: actor.id } : {}),
  ...(actor.roles.includes('COURIER') ? { courierUserId: actor.id } : {}),
});

const OPERATIONAL_MESSAGE_TEXT: Record<OperationalMessageType, string> = {
  [OperationalMessageType.ARRIVING]: 'Estoy llegando.',
  [OperationalMessageType.ADDRESS_NOT_FOUND]: 'No encuentro la dirección.',
  [OperationalMessageType.TRAFFIC_DELAY]: 'Hay mucho tráfico, voy a demorarme.',
  [OperationalMessageType.DELIVERY_ISSUE]: 'Tengo un inconveniente con la entrega.',
  [OperationalMessageType.OTHER]: '',
};

const toSendOperationalMessageInput = (
  orderId: number,
  body: OperationalMessageBody,
  actor: AuthenticatedUser,
): SendOperationalMessageInput => {
  const courierId = requireCourierId(actor);
  const text =
    body.type === OperationalMessageType.OTHER
      ? (body.text ?? '')
      : OPERATIONAL_MESSAGE_TEXT[body.type];

  return {
    orderId,
    senderId: actor.id,
    courierId,
    type: body.type,
    text,
  };
};

const toListOperationalMessagesInput = (
  orderId: number,
  query: ListOperationalMessagesQuery,
  actor: AuthenticatedUser,
): ListOperationalMessagesInput => ({
  orderId,
  actorId: actor.id,
  actorRoles: actor.roles,
  limit: query.limit,
  cursor: query.cursor,
});

const toUpdateEstimatedDeliveryInput = (
  orderId: number,
  body: z.infer<typeof updateEstimatedDeliverySchema>,
  actor: AuthenticatedUser,
): UpdateEstimatedDeliveryInput => ({
  orderId,
  estimatedDeliveryAt: body.estimatedDeliveryAt,
  expectedVersion: body.expectedVersion,
  actorId: actor.id,
  actorRoles: actor.roles,
  merchantId: actor.merchantId,
  courierId: actor.courierId,
});

const toConfirmCustomPriceInput = (
  orderId: number,
  body: z.infer<typeof confirmCustomPriceSchema>,
  actor: AuthenticatedUser,
): ConfirmCustomPriceInput => ({
  orderId,
  total: body.total,
  expectedVersion: body.expectedVersion,
  actorId: actor.id,
  actorRoles: actor.roles,
  courierId: actor.courierId,
});

const toAddOrderItemsInput = (
  orderId: number,
  body: z.infer<typeof addOrderItemsSchema>,
  actor: AuthenticatedUser,
  items: OrderItemInput[],
): AddOrderItemsInput => ({
  orderId,
  expectedVersion: body.expectedVersion,
  items,
  actorId: actor.id,
  actorRoles: actor.roles,
  merchantId: actor.merchantId,
});

const resolveListFilters = (
  query: z.infer<typeof listOrdersQuerySchema>,
  actor: AuthenticatedUser,
): ListOrdersFilters => {
  const filters: ListOrdersFilters = {};
  const roleScope = query.roleScope ?? actor.role.toLowerCase();

  switch (roleScope) {
    case 'admin':
      if (!actor.roles.includes('ADMIN')) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Only admins can query all orders',
        });
      }
      break;
    case 'customer':
      if (!actor.roles.includes('CUSTOMER') && !actor.roles.includes('ADMIN')) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Not authorized to query customer orders',
        });
      }
      filters.customerId = actor.id;
      break;
    case 'merchant':
      if (!actor.roles.includes('MERCHANT') && !actor.roles.includes('ADMIN')) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Not authorized to query merchant orders',
        });
      }
      if (!actor.merchantId) {
        throw new HttpError(400, {
          title: 'Merchant scope unavailable',
          detail: 'Merchant identifier missing from session',
        });
      }
      filters.merchantId = actor.merchantId;
      break;
    case 'courier':
      if (!actor.roles.includes('COURIER') && !actor.roles.includes('ADMIN')) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Not authorized to query courier orders',
        });
      }
      if (!actor.courierId) {
        throw new HttpError(400, {
          title: 'Courier scope unavailable',
          detail: 'Courier identifier missing from session',
        });
      }
      filters.courierId = actor.courierId;
      break;
    default:
      filters.customerId = actor.id;
      break;
  }

  if (query.status) {
    filters.statuses = query.status;
  }

  if (query.limit) {
    filters.limit = query.limit;
  }

  if (query.cursor) {
    filters.cursor = query.cursor;
  }

  return filters;
};

export const registerOrderRoutes = (app: Express, deps: OrdersDependencies): void => {
  const router = Router();
  const orderService =
    deps.orderService ??
    new OrderService(
      deps.prisma,
      deps.logger,
      deps.gateway,
      {
        confirmationDelayMs: env.AUTO_ASSIGNMENT_CONFIRMATION_DELAY_MS,
        assignmentDelayMs: env.AUTO_ASSIGNMENT_DELAY_MS,
        offerTimeoutMs: env.COURIER_OFFER_TIMEOUT_MS,
        roundDelayMs: env.COURIER_OFFER_ROUND_DELAY_MS,
        noCourierRetryMs: env.COURIER_OFFER_NO_COURIER_RETRY_MS,
      },
      merchantId => loadOperationalCourierCandidates(deps.authClient, merchantId),
    );
  const courierLocationService = new CourierLocationService(deps.prisma, deps.redis, deps.gateway);

  const createOrderLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:orders:create`,
      limit: 20,
      windowMs: 60_000,
    }),
  );

  const mutateOrderLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:orders:mutate`,
      limit: 60,
      windowMs: 60_000,
    }),
  );

  const updateLocationLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:tracking:update`,
      limit: 120,
      windowMs: 60_000,
    }),
  );

  router.get(
    '/orders/status-contract',
    deps.authenticate,
    ensurePermission('orders:read'),
    (_req, res) => {
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('X-Order-Status-Contract-Version', String(ORDER_STATUS_CONTRACT_VERSION));
      res.status(200).json(orderStatusContractPayload());
    },
  );

  router.get(
    '/courier-offers/current',
    deps.authenticate,
    ensurePermission('orders:respond-offer'),
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const offer = await orderService.getCurrentCourierOffer(requireCourierId(actor));
      const references = offer
        ? await resolveOrderReferences(
            [offer.order],
            new Set<OrderExpandField>(['customer', 'merchant']),
            deps.authClient,
          ).catch(() => undefined)
        : undefined;
      res.status(200).json({
        data: offer ? presentCurrentCourierOffer(offer, references) : null,
        serverNow: new Date().toISOString(),
      });
    }),
  );

  router.post(
    '/courier-offers/:offerId/accept',
    deps.authenticate,
    ensurePermission('orders:respond-offer'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const order = await orderService.acceptCourierOffer(
        toCourierOfferResponseInput(requireOfferId(req.params), actor),
      );
      const references = await resolveOrderReferences(
        [order],
        new Set<OrderExpandField>(['customer', 'merchant']),
        deps.authClient,
      ).catch(() => undefined);
      res.status(200).json(presentOrder(order, references));
    }),
  );

  router.post(
    '/courier-offers/:offerId/reject',
    deps.authenticate,
    ensurePermission('orders:respond-offer'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const offer = await orderService.rejectCourierOffer(
        toCourierOfferResponseInput(requireOfferId(req.params), actor),
      );
      res.status(200).json({
        data: presentCourierOffer(offer),
        serverNow: new Date().toISOString(),
      });
    }),
  );

  router.post(
    '/orders',
    deps.authenticate,
    ensurePermission('orders:create'),
    createOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const body = createOrderSchema.parse(req.body);
      const authorization = req.header('authorization');
      if (!authorization) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'Authorization header missing',
        });
      }

      assertMerchantScopeForOrder(actor, body.merchantId);
      const validated = await buildValidatedOrderItems(
        body.items,
        body.merchantId,
        body.currency,
        deps.productsClient,
        authorization,
      );
      assertOrderFulfillmentCompatibility(validated.products, body.fulfillmentType);

      const automaticAssignmentContext = requiresAutomaticCourierAssignment(body.fulfillmentType)
        ? await loadCatalogAutomaticAssignmentContext(deps.authClient, body.merchantId)
        : { autoConfirmOrders: false, merchantUserId: undefined, deliveryCost: 0 };
      const deliveryFee = automaticAssignmentContext.deliveryCost;
      if (body.deliveryFee !== undefined && !pricesMatch(body.deliveryFee, deliveryFee)) {
        throw new HttpError(409, {
          title: 'Delivery fee changed',
          detail: `The delivery fee for this order is ${deliveryFee}`,
          extensions: { deliveryFee },
        });
      }

      const order = await orderService.createOrder(
        toCreateOrderInput(
          body,
          actor,
          validated.items,
          validated.currency,
          automaticAssignmentContext.autoConfirmOrders,
          deliveryFee,
          automaticAssignmentContext.merchantUserId,
        ),
      );
      const response = presentOrder(order);

      await persistIdempotencyRecord(
        deps.prisma,
        req.header('idempotency-key'),
        req.body,
        response,
        201,
      );

      res.status(201).json(response);
    }),
  );

  router.post(
    '/orders/custom',
    deps.authenticate,
    ensurePermission('orders:create'),
    createOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const body = createCustomOrderSchema.parse(req.body);
      const order = await orderService.createCustomOrder(toCreateCustomOrderInput(body, actor));
      const response = presentOrder(order);

      await persistIdempotencyRecord(
        deps.prisma,
        req.header('idempotency-key'),
        req.body,
        response,
        201,
      );

      res.status(201).json(response);
    }),
  );

  // Lets the app show the delivery cost while the customer is still choosing origin/destination.
  router.post(
    '/orders/custom/quote',
    deps.authenticate,
    ensurePermission('orders:create'),
    mutateOrderLimiter,
    (req, res) => {
      const body = quoteCustomOrderSchema.parse(req.body);
      res.status(200).json({
        ...quoteCustomDelivery(body.origin, body.destination),
        currency: 'PYG',
      });
    },
  );

  router.post(
    '/orders/:orderId/assign',
    deps.authenticate,
    ensurePermission('orders:assign'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const body = assignCourierSchema.parse(req.body);
      const references = await deps.authClient.lookupReferences({
        courierIds: [body.courierId],
        operationalCouriersOnly: true,
      });
      const courier = references.couriers.find(candidate => candidate.id === body.courierId);
      const courierUserId = courier?.user?.id;
      if (!courierUserId) {
        throw new HttpError(404, {
          title: 'Courier not found',
          detail: 'Courier does not exist or has no associated user',
        });
      }
      const order = await orderService.assignCourier(
        toAssignCourierInput(orderId, body, actor, courierUserId),
      );
      res.status(200).json(presentOrder(order));
    }),
  );

  router.post(
    '/orders/:orderId/messages',
    deps.authenticate,
    ensurePermission('orders:update-status'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const body = operationalMessageSchema.parse(req.body);
      const message = await orderService.sendOperationalMessage(
        toSendOperationalMessageInput(orderId, body, actor),
      );

      res.status(201).json({ data: presentOperationalMessage(message) });
    }),
  );

  router.get(
    '/orders/:orderId/messages',
    deps.authenticate,
    ensurePermission('orders:read'),
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const query = listOperationalMessagesQuerySchema.parse(req.query);
      const page = await orderService.listOperationalMessages(
        toListOperationalMessagesInput(orderId, query, actor),
      );

      res.status(200).json({
        data: page.messages.map(presentOperationalMessage),
        cursor: page.cursor,
      });
    }),
  );

  router.patch(
    '/orders/:orderId/items',
    deps.authenticate,
    ensurePermission('orders:update-items'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const body = addOrderItemsSchema.parse(req.body);
      const authorization = req.header('authorization');
      if (!authorization) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'Authorization header missing',
        });
      }

      const order = await orderService.getOrderByIdOrThrow(orderId);
      assertOrderItemsUpdateAccess(actor, order);
      if (order.orderType === OrderType.CUSTOM || !order.merchantId) {
        throw new HttpError(409, {
          title: 'Order items cannot be updated',
          detail: 'Custom orders do not use catalog items',
        });
      }
      const incomingProductIds = new Set(body.items.map(item => item.productId));
      const existingItemRequests = readOrderItemProductIds(order.items)
        .filter(productId => !incomingProductIds.has(productId))
        .map(productId => ({ productId, quantity: 1 }));
      const [validated, existingProductMap] = await Promise.all([
        buildValidatedOrderItems(
          body.items,
          order.merchantId,
          order.currency,
          deps.productsClient,
          authorization,
        ),
        loadProductsById(existingItemRequests, deps.productsClient, authorization),
      ]);
      assertOrderFulfillmentCompatibility(
        [...existingProductMap.values(), ...validated.products],
        order.fulfillmentType,
      );

      const updatedOrder = await orderService.addItems(
        toAddOrderItemsInput(orderId, body, actor, validated.items),
      );
      res.status(200).json(presentOrder(updatedOrder));
    }),
  );

  router.patch(
    '/orders/:orderId/price',
    deps.authenticate,
    ensurePermission('orders:update-status'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const body = confirmCustomPriceSchema.parse(req.body);
      const order = await orderService.confirmCustomPrice(
        toConfirmCustomPriceInput(orderId, body, actor),
      );
      res.status(200).json(presentOrder(order));
    }),
  );

  router.patch(
    '/orders/:orderId/estimated-delivery',
    deps.authenticate,
    ensurePermission('orders:update-estimate'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const body = updateEstimatedDeliverySchema.parse(req.body);
      const order = await orderService.updateEstimatedDelivery(
        toUpdateEstimatedDeliveryInput(orderId, body, actor),
      );
      res.status(200).json(presentOrder(order));
    }),
  );

  router.patch(
    '/orders/:orderId/status',
    deps.authenticate,
    ensurePermission('orders:update-status'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const body = updateStatusSchema.parse(req.body);
      const order = await orderService.updateStatus(toUpdateStatusInput(orderId, body, actor));
      if (order.status === OrderStatus.DELIVERED || order.status === OrderStatus.CANCELED) {
        await courierLocationService.clearLocation(orderId);
      }
      res.status(200).json(presentOrder(order));
    }),
  );

  router.post(
    '/orders/:orderId/cancel',
    deps.authenticate,
    ensurePermission('orders:create'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const body = cancelOrderSchema.parse(req.body);
      const existing = await orderService.getOrderByIdOrThrow(orderId);
      if (existing.customerId !== actor.id && !actor.roles.includes('ADMIN')) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Only the customer who placed the order can cancel it',
        });
      }
      const order = await orderService.updateStatus(
        toUpdateStatusInput(
          orderId,
          { toStatus: OrderStatus.CANCELED, expectedVersion: body.expectedVersion },
          actor,
        ),
      );
      await courierLocationService.clearLocation(orderId);
      res.status(200).json(presentOrder(order));
    }),
  );

  router.put(
    '/orders/:orderId/courier-location',
    deps.authenticate,
    updateLocationLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const body = courierLocationSchema.parse(req.body);
      const result = await courierLocationService.updateLocation(orderId, actor, body);
      res.status(200).json(result);
    }),
  );

  router.get(
    '/orders/:orderId/courier-location',
    deps.authenticate,
    ensurePermission('orders:read'),
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const result = await courierLocationService.getLocation(orderId, actor);
      res.status(200).json(result);
    }),
  );

  router.get(
    '/orders',
    deps.authenticate,
    ensurePermission('orders:read'),
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const query = listOrdersQuerySchema.parse(req.query);
      const expand = parseOrderExpand(req.query.expand);
      const filters = resolveListFilters(query, actor);
      const [orders, summary] = await Promise.all([
        orderService.listOrders(filters),
        loadCourierDashboardSummary(deps.authClient, actor.courierId),
      ]);
      const references = await resolveOrderReferences(orders, expand, deps.authClient);
      res.status(200).json({
        data: presentOrders(orders, references),
        cursor: orders.length > 0 ? orders[orders.length - 1]?.id : null,
        ...(summary ? { summary } : {}),
      });
    }),
  );

  router.get(
    '/orders/:orderId',
    deps.authenticate,
    ensurePermission('orders:read'),
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const expand = parseOrderExpand(req.query.expand);
      const order = await orderService.getOrderById(orderId);
      if (!order) {
        throw new HttpError(404, {
          title: 'Order not found',
          detail: 'Order does not exist',
        });
      }

      if (!actor.roles.includes('ADMIN')) {
        if (actor.merchantId && order.merchantId === actor.merchantId) {
          // allowed
        } else if (actor.courierId && order.courierId === actor.courierId) {
          // allowed
        } else if (order.customerId === actor.id) {
          // allowed
        } else {
          throw new HttpError(403, {
            title: 'Forbidden',
            detail: 'Order not accessible with current role',
          });
        }
      }

      const references = await resolveOrderReferences([order], expand, deps.authClient);
      res.status(200).json(presentOrder(order, references));
    }),
  );

  router.delete(
    '/orders/:orderId',
    deps.authenticate,
    ensurePermission('orders:manage'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const order = await orderService.getOrderById(orderId);

      if (!order) {
        throw new HttpError(404, {
          title: 'Order not found',
          detail: 'Order does not exist',
        });
      }

      assertOrderDeleteAccess(actor, order);
      await orderService.deleteOrder(orderId);
      await courierLocationService.clearLocation(orderId);
      res.status(204).send();
    }),
  );

  app.use('/api/v1', router);
};
