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

describe('catalog order payment and delivery location', () => {
  const createInput = {
    merchantId: 101,
    customerId: 201,
    autoConfirmOrders: false,
    fulfillmentType: OrderFulfillmentType.DELIVERY,
    address: 'Av. España 123',
    addressReference: 'Portón negro, piso 2',
    deliveryLocation: { latitude: -25.2867, longitude: -57.647 },
    contactPhone: '0981123456',
    items: [{ productId: 1, name: 'Empanada', quantity: 2, unitPrice: 5000 }],
    deliveryFee: 7000,
    createdBy: 201,
  };

  it('stores the payment method, cash amount and delivery details', async () => {
    const { service, transaction } = buildService(baseOrder());

    await service.createOrder({ ...createInput, payment: { method: 'CASH', cashAmount: 20000 } });

    const created = transaction.order.create.mock.calls[0]?.[0].data;
    expect(created).toMatchObject({
      paymentMethod: 'CASH',
      addressReference: 'Portón negro, piso 2',
      deliveryLatitude: -25.2867,
      deliveryLongitude: -57.647,
      contactPhone: '0981123456',
    });
    expect(created.cashAmount.toString()).toBe('20000');
    expect(transaction.outboxEvent.create.mock.calls[0]?.[0].data.payload).toMatchObject({
      paymentMethod: 'CASH',
      cashAmount: '20000',
    });
  });

  it('rejects cash that does not cover the total including delivery', async () => {
    const { service, transaction } = buildService(baseOrder());

    await expect(
      service.createOrder({ ...createInput, payment: { method: 'CASH', cashAmount: 15000 } }),
    ).rejects.toMatchObject({ status: 400, title: 'Cash amount too low' });
    expect(transaction.order.create).not.toHaveBeenCalled();
  });

  it('ignores cash amounts for transfers', async () => {
    const { service, transaction } = buildService(baseOrder());

    await service.createOrder({
      ...createInput,
      payment: { method: 'TRANSFER', cashAmount: 1 },
    });

    const created = transaction.order.create.mock.calls[0]?.[0].data;
    expect(created).toMatchObject({ paymentMethod: 'TRANSFER', cashAmount: null });
  });

  it('presents change due, location and contact for the courier', () => {
    const presented = presentOrder(
      baseOrder({
        paymentMethod: 'CASH',
        cashAmount: new Prisma.Decimal(20000),
        addressReference: 'Portón negro',
        deliveryLatitude: -25.2867,
        deliveryLongitude: -57.647,
        contactPhone: '0981123456',
      }) as unknown as OrderWithHistory,
    );

    expect(presented).toMatchObject({
      paymentMethod: 'CASH',
      cashAmount: '20000',
      changeDue: '3000',
      addressReference: 'Portón negro',
      deliveryLocation: { latitude: -25.2867, longitude: -57.647 },
      contactPhone: '0981123456',
    });

    const grown = presentOrder(
      baseOrder({
        paymentMethod: 'CASH',
        cashAmount: new Prisma.Decimal(15000),
        deliveryLatitude: null,
        deliveryLongitude: null,
      }) as unknown as OrderWithHistory,
    );
    expect(grown).toMatchObject({ changeDue: null, deliveryLocation: null });
  });
});
