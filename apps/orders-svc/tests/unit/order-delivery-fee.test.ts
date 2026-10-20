import {
  OrderFulfillmentType,
  OrderStatus,
  OrderType,
  PriceStatus,
  Prisma,
  type PrismaClient,
} from '#prisma/client';
import type { Logger } from '@apipedidos/shared';
import { describe, expect, it, vi } from 'vitest';

import { presentOrder } from '../../src/modules/orders/order-presenter';
import { OrderService, type OrderWithHistory } from '../../src/modules/orders/order-service';
import type { OrdersGateway } from '../../src/ws/orders-gateway';

const timestamp = new Date('2026-10-15T12:00:00.000Z');

const baseOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 9001,
  customerId: 201,
  merchantId: 101,
  courierId: null,
  orderType: OrderType.CATALOG,
  fulfillmentType: OrderFulfillmentType.DELIVERY,
  status: OrderStatus.PLACED,
  items: [{ productId: 1, sku: null, name: 'Empanada', quantity: 2, unitPrice: 5000 }],
  total: new Prisma.Decimal(17000),
  deliveryFee: new Prisma.Decimal(7000),
  currency: 'PYG',
  address: 'Av. España 123',
  notes: null,
  addressReference: null,
  deliveryLatitude: null,
  deliveryLongitude: null,
  contactPhone: null,
  paymentMethod: null,
  cashAmount: null,
  customRequest: null,
  estimatedDeliveryCost: null,
  estimatedDeliveryAt: new Date(timestamp.getTime() + 30 * 60_000),
  priceStatus: PriceStatus.CONFIRMED,
  automaticConfirmationEnabled: false,
  version: 0,
  createdAt: timestamp,
  updatedAt: timestamp,
  statusHistory: [],
  ...overrides,
});

const buildService = (order: ReturnType<typeof baseOrder>) => {
  const transaction = {
    $executeRaw: vi.fn(),
    order: {
      create: vi.fn().mockResolvedValue(order),
      findUnique: vi.fn().mockResolvedValue(order),
      update: vi.fn().mockResolvedValue(order),
    },
    outboxEvent: { create: vi.fn().mockResolvedValue({ id: 1 }) },
    automaticAssignmentJob: { upsert: vi.fn() },
  };
  const prisma = {
    ...transaction,
    $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
      callback(transaction),
    ),
  } as unknown as PrismaClient;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
  const gateway = {
    emitToOrder: vi.fn(),
    emitToUser: vi.fn(),
    emitToMerchant: vi.fn(),
    emitToCourier: vi.fn(),
    emitToAdmins: vi.fn(),
  } as unknown as OrdersGateway;

  return { service: new OrderService(prisma, logger, gateway), transaction };
};

describe('catalog order delivery fee', () => {
  it('adds the merchant delivery fee to the order total', async () => {
    const { service, transaction } = buildService(baseOrder());

    await service.createOrder({
      merchantId: 101,
      customerId: 201,
      autoConfirmOrders: false,
      fulfillmentType: OrderFulfillmentType.DELIVERY,
      address: 'Av. España 123',
      items: [{ productId: 1, name: 'Empanada', quantity: 2, unitPrice: 5000 }],
      deliveryFee: 7000,
      createdBy: 201,
    });

    const created = transaction.order.create.mock.calls[0]?.[0].data;
    expect(created.total.toString()).toBe('17000');
    expect(created.deliveryFee.toString()).toBe('7000');
    const outbox = transaction.outboxEvent.create.mock.calls[0]?.[0].data.payload;
    expect(outbox).toMatchObject({ total: '17000', deliveryFee: '7000' });
  });

  it('keeps the delivery fee when items are added to an open order', async () => {
    const { service, transaction } = buildService(baseOrder());

    await service.addItems({
      orderId: 9001,
      expectedVersion: 0,
      items: [{ productId: 2, name: 'Gaseosa', quantity: 1, unitPrice: 8000 }],
      actorId: 201,
      actorRoles: ['CUSTOMER'],
    });

    const update = transaction.order.update.mock.calls[0]?.[0].data;
    expect(update.total.toString()).toBe('25000');
  });

  it('presents subtotal and delivery fee separately', () => {
    const presented = presentOrder(baseOrder() as unknown as OrderWithHistory);
    expect(presented).toMatchObject({ subtotal: '10000', deliveryFee: '7000', total: '17000' });

    const legacy = presentOrder(baseOrder({ deliveryFee: null }) as unknown as OrderWithHistory);
    expect(legacy).toMatchObject({ subtotal: '17000', deliveryFee: '0', total: '17000' });

    const custom = presentOrder(
      baseOrder({
        orderType: OrderType.CUSTOM,
        total: null,
        deliveryFee: null,
      }) as unknown as OrderWithHistory,
    );
    expect(custom).toMatchObject({ subtotal: null, deliveryFee: null, total: null });
  });
});
