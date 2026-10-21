import { describe, expect, it } from 'vitest';
import pino from 'pino';

import { OrderFulfillmentType } from '#prisma/client';

import {
  assertOrderFulfillmentCompatibility,
  assertServiceOrderNotMixed,
  compatibleOrderFulfillmentTypes,
  requiresAutomaticCourierAssignment,
} from '../../src/modules/orders/order-fulfillment';
import { ProductsClient, type ProductSnapshot } from '../../src/modules/products/products-client';

const product = (
  id: number,
  type: ProductSnapshot['type'],
  serviceMode?: string,
): ProductSnapshot => ({
  id,
  merchantId: 101,
  type,
  sku: `ITEM-${id}`,
  name: `Item ${id}`,
  price: 10,
  currency: 'PYG',
  available: true,
  availabilityStatus: 'AVAILABLE',
  metadata: serviceMode ? { serviceMode } : null,
});

describe('order fulfillment compatibility', () => {
  it('requires automatic courier assignment only for delivery orders', () => {
    expect(requiresAutomaticCourierAssignment(OrderFulfillmentType.DELIVERY)).toBe(true);
    expect(requiresAutomaticCourierAssignment(OrderFulfillmentType.PICKUP)).toBe(false);
  });

  it('reads item type and service mode from the products service', async () => {
    const productsClient = new ProductsClient(pino({ level: 'silent' }));

    const service = await productsClient.getProductById(1004, 'Bearer customer-token');

    expect(service).toMatchObject({
      type: 'SERVICE',
      metadata: { serviceMode: 'DELIVERY' },
    });
  });

  // A service's mode says where it is performed; the merchant arranges it, no courier involved.
  it('orders a service only as pickup, whatever its mode', () => {
    const products = [product(2, 'SERVICE', 'DELIVERY')];

    expect(compatibleOrderFulfillmentTypes(products)).toEqual([OrderFulfillmentType.PICKUP]);
    expect(() =>
      assertOrderFulfillmentCompatibility(products, OrderFulfillmentType.PICKUP),
    ).not.toThrow();
    expect(() =>
      assertOrderFulfillmentCompatibility(products, OrderFulfillmentType.DELIVERY),
    ).toThrow(/allowed: PICKUP/);
  });

  it('orders services performed in different places together as pickup', () => {
    const products = [
      product(2, 'SERVICE', 'DELIVERY'),
      product(3, 'SERVICE', 'PICKUP'),
      product(4, 'SERVICE'),
    ];

    expect(compatibleOrderFulfillmentTypes(products)).toEqual([OrderFulfillmentType.PICKUP]);
  });

  it('rejects products and services in the same order', () => {
    const products = [product(1, 'PRODUCT', 'PICKUP'), product(2, 'SERVICE', 'PICKUP')];

    for (const fulfillmentType of [OrderFulfillmentType.DELIVERY, OrderFulfillmentType.PICKUP]) {
      expect(() => assertOrderFulfillmentCompatibility(products, fulfillmentType)).toThrow(
        expect.objectContaining({
          extensions: expect.objectContaining({ code: 'SERVICE_ORDER_MIXED_ITEMS' }),
        }),
      );
    }
  });

  it('ignores lines without a type when checking a service order for products', () => {
    expect(() => assertServiceOrderNotMixed(['SERVICE', null, undefined])).not.toThrow();
    expect(() => assertServiceOrderNotMixed(['PRODUCT', 'SERVICE'])).toThrow(
      /se piden por separado/,
    );
  });

  it('rejects products without a shared fulfillment type', () => {
    const products = [product(1, 'PRODUCT', 'PICKUP'), product(2, 'PRODUCT', 'DELIVERY')];

    expect(compatibleOrderFulfillmentTypes(products)).toEqual([]);
    expect(() =>
      assertOrderFulfillmentCompatibility(products, OrderFulfillmentType.DELIVERY),
    ).toThrow(/split them into separate orders/);
  });

  it('rejects a selected fulfillment type that is not shared by all products', () => {
    const products = [product(1, 'PRODUCT'), product(2, 'PRODUCT', 'DELIVERY')];

    expect(() =>
      assertOrderFulfillmentCompatibility(products, OrderFulfillmentType.PICKUP),
    ).toThrow(/allowed: DELIVERY/);
  });

  it('keeps both fulfillment types when product mode is unrestricted', () => {
    const products = [product(1, 'PRODUCT'), product(2, 'PRODUCT', 'both')];

    expect(compatibleOrderFulfillmentTypes(products)).toEqual([
      OrderFulfillmentType.DELIVERY,
      OrderFulfillmentType.PICKUP,
    ]);
  });

  // H05: an unknown explicit value used to fall back to "both" and enable delivery.
  it('enables no fulfillment type for an unknown explicit mode', () => {
    const products = [product(1, 'PRODUCT'), product(2, 'PRODUCT', 'DELIVERY_PICKUP')];

    expect(compatibleOrderFulfillmentTypes(products)).toEqual([]);
    expect(compatibleOrderFulfillmentTypes([product(3, 'SERVICE', 'DELIVERY_PICKUP')])).toEqual([]);
    expect(() =>
      assertOrderFulfillmentCompatibility(products, OrderFulfillmentType.DELIVERY),
    ).toThrow(
      expect.objectContaining({
        extensions: expect.objectContaining({ code: 'PRODUCT_FULFILLMENT_MODE_INVALID' }),
      }),
    );
  });
});
