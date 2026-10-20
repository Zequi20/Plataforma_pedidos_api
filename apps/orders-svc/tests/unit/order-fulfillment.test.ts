import { describe, expect, it } from 'vitest';
import pino from 'pino';

import { OrderFulfillmentType } from '#prisma/client';

import {
  assertOrderFulfillmentCompatibility,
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

  it('allows a product and a delivery service in a delivery order', () => {
    const products = [product(1, 'PRODUCT'), product(2, 'SERVICE', 'DELIVERY')];

    expect(compatibleOrderFulfillmentTypes(products)).toEqual([OrderFulfillmentType.DELIVERY]);
    expect(() =>
      assertOrderFulfillmentCompatibility(products, OrderFulfillmentType.DELIVERY),
    ).not.toThrow();
  });

  it('allows a product and a pickup service in a pickup order', () => {
    const products = [product(1, 'PRODUCT'), product(2, 'SERVICE', 'PICKUP')];

    expect(compatibleOrderFulfillmentTypes(products)).toEqual([OrderFulfillmentType.PICKUP]);
    expect(() =>
      assertOrderFulfillmentCompatibility(products, OrderFulfillmentType.PICKUP),
    ).not.toThrow();
  });

  it('rejects items without a shared fulfillment type', () => {
    const products = [product(1, 'PRODUCT', 'PICKUP'), product(2, 'SERVICE', 'DELIVERY')];

    expect(compatibleOrderFulfillmentTypes(products)).toEqual([]);
    expect(() =>
      assertOrderFulfillmentCompatibility(products, OrderFulfillmentType.DELIVERY),
    ).toThrow(/split them into separate orders/);
  });

  it('rejects a selected fulfillment type that is not shared by all items', () => {
    const products = [product(1, 'PRODUCT'), product(2, 'SERVICE', 'DELIVERY')];

    expect(() =>
      assertOrderFulfillmentCompatibility(products, OrderFulfillmentType.PICKUP),
    ).toThrow(/allowed: DELIVERY/);
  });

  it('keeps both fulfillment types when service mode is unrestricted', () => {
    const products = [product(1, 'PRODUCT'), product(2, 'SERVICE', 'both')];

    expect(compatibleOrderFulfillmentTypes(products)).toEqual([
      OrderFulfillmentType.DELIVERY,
      OrderFulfillmentType.PICKUP,
    ]);
  });

  // H05: an unknown explicit value used to fall back to "both" and enable delivery.
  it('enables no fulfillment type for an unknown explicit mode', () => {
    const products = [product(1, 'PRODUCT'), product(2, 'SERVICE', 'DELIVERY_PICKUP')];

    expect(compatibleOrderFulfillmentTypes(products)).toEqual([]);
    expect(() =>
      assertOrderFulfillmentCompatibility(products, OrderFulfillmentType.DELIVERY),
    ).toThrow(
      expect.objectContaining({
        extensions: expect.objectContaining({ code: 'PRODUCT_FULFILLMENT_MODE_INVALID' }),
      }),
    );
  });
});
