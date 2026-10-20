import { OrderFulfillmentType } from '#prisma/client';
import { HttpError, resolveCatalogFulfillmentMode } from '@apipedidos/shared';

import type { ProductSnapshot } from '../products/products-client';

const ORDER_FULFILLMENT_TYPES: readonly OrderFulfillmentType[] = [
  OrderFulfillmentType.DELIVERY,
  OrderFulfillmentType.PICKUP,
];

type FulfillmentProduct = Pick<ProductSnapshot, 'metadata'> &
  Partial<Pick<ProductSnapshot, 'id' | 'name'>>;

export const requiresAutomaticCourierAssignment = (
  fulfillmentType: OrderFulfillmentType,
): boolean => fulfillmentType === OrderFulfillmentType.DELIVERY;

// The same contract applies to PRODUCT and SERVICE items; an unknown explicit mode enables nothing.
export const productFulfillmentTypes = (
  product: Pick<ProductSnapshot, 'metadata'>,
): readonly OrderFulfillmentType[] =>
  resolveCatalogFulfillmentMode(product.metadata).fulfillmentTypes as OrderFulfillmentType[];

export const compatibleOrderFulfillmentTypes = (
  products: Array<Pick<ProductSnapshot, 'metadata'>>,
): OrderFulfillmentType[] =>
  ORDER_FULFILLMENT_TYPES.filter(fulfillmentType =>
    products.every(product => productFulfillmentTypes(product).includes(fulfillmentType)),
  );

export const assertOrderFulfillmentCompatibility = (
  products: FulfillmentProduct[],
  fulfillmentType: OrderFulfillmentType,
): void => {
  const invalid = products.filter(
    product => resolveCatalogFulfillmentMode(product.metadata).source === 'INVALID',
  );
  if (invalid.length > 0) {
    throw new HttpError(409, {
      type: 'urn:y4pido:problem:product-fulfillment-mode-invalid',
      title: 'Incompatible fulfillment',
      detail:
        'Algunos productos tienen una modalidad de entrega no reconocida y no se pueden pedir hasta que el comercio la corrija.',
      extensions: {
        code: 'PRODUCT_FULFILLMENT_MODE_INVALID',
        products: invalid.map(product => ({
          productId: product.id,
          name: product.name,
          serviceMode: resolveCatalogFulfillmentMode(product.metadata).rawValue,
        })),
      },
    });
  }

  const compatibleTypes = compatibleOrderFulfillmentTypes(products);

  if (compatibleTypes.length === 0) {
    throw new HttpError(409, {
      title: 'Incompatible fulfillment',
      detail:
        'Order items do not share a compatible fulfillment type; split them into separate orders',
      extensions: { code: 'FULFILLMENT_TYPES_INCOMPATIBLE', allowedFulfillmentTypes: [] },
    });
  }

  if (!compatibleTypes.includes(fulfillmentType)) {
    throw new HttpError(409, {
      title: 'Incompatible fulfillment',
      detail: `Fulfillment type ${fulfillmentType} is not compatible with all order items; allowed: ${compatibleTypes.join(', ')}`,
      extensions: {
        code: 'FULFILLMENT_TYPE_NOT_ALLOWED',
        allowedFulfillmentTypes: compatibleTypes,
      },
    });
  }
};
