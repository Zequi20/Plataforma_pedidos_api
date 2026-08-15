import { OrderFulfillmentType } from '#prisma/client';
import { HttpError } from '@apipedidos/shared';

import type { ProductSnapshot } from '../products/products-client';

const ORDER_FULFILLMENT_TYPES: readonly OrderFulfillmentType[] = [
  OrderFulfillmentType.DELIVERY,
  OrderFulfillmentType.PICKUP,
];

export const requiresAutomaticCourierAssignment = (
  fulfillmentType: OrderFulfillmentType,
): boolean => fulfillmentType === OrderFulfillmentType.DELIVERY;

export const productFulfillmentTypes = (
  product: Pick<ProductSnapshot, 'metadata'>,
): readonly OrderFulfillmentType[] => {
  const serviceMode = product.metadata?.serviceMode;
  const normalizedMode = typeof serviceMode === 'string' ? serviceMode.trim().toUpperCase() : '';

  if (normalizedMode === 'DELIVERY') {
    return [OrderFulfillmentType.DELIVERY];
  }

  if (normalizedMode === 'PICKUP') {
    return [OrderFulfillmentType.PICKUP];
  }

  return ORDER_FULFILLMENT_TYPES;
};

export const compatibleOrderFulfillmentTypes = (
  products: Array<Pick<ProductSnapshot, 'metadata'>>,
): OrderFulfillmentType[] =>
  ORDER_FULFILLMENT_TYPES.filter(fulfillmentType =>
    products.every(product => productFulfillmentTypes(product).includes(fulfillmentType)),
  );

export const assertOrderFulfillmentCompatibility = (
  products: Array<Pick<ProductSnapshot, 'metadata'>>,
  fulfillmentType: OrderFulfillmentType,
): void => {
  const compatibleTypes = compatibleOrderFulfillmentTypes(products);

  if (compatibleTypes.length === 0) {
    throw new HttpError(409, {
      title: 'Incompatible fulfillment',
      detail:
        'Order items do not share a compatible fulfillment type; split them into separate orders',
    });
  }

  if (!compatibleTypes.includes(fulfillmentType)) {
    throw new HttpError(409, {
      title: 'Incompatible fulfillment',
      detail: `Fulfillment type ${fulfillmentType} is not compatible with all order items; allowed: ${compatibleTypes.join(', ')}`,
    });
  }
};
