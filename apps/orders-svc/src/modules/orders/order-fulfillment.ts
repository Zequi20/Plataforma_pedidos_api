import { OrderFulfillmentType } from '#prisma/client';
import {
  catalogItemFulfillmentTypes,
  HttpError,
  resolveCatalogFulfillmentMode,
} from '@apipedidos/shared';

import type { ProductSnapshot } from '../products/products-client';

const ORDER_FULFILLMENT_TYPES: readonly OrderFulfillmentType[] = [
  OrderFulfillmentType.DELIVERY,
  OrderFulfillmentType.PICKUP,
];

type TypedProduct = Pick<ProductSnapshot, 'metadata'> & Partial<Pick<ProductSnapshot, 'type'>>;

type FulfillmentProduct = TypedProduct & Partial<Pick<ProductSnapshot, 'id' | 'name'>>;

export const requiresAutomaticCourierAssignment = (
  fulfillmentType: OrderFulfillmentType,
): boolean => fulfillmentType === OrderFulfillmentType.DELIVERY;

// An unknown explicit mode enables nothing; a SERVICE is always PICKUP, whatever its mode says.
export const productFulfillmentTypes = (product: TypedProduct): readonly OrderFulfillmentType[] =>
  catalogItemFulfillmentTypes(
    product.type,
    resolveCatalogFulfillmentMode(product.metadata),
  ) as OrderFulfillmentType[];

export const compatibleOrderFulfillmentTypes = (products: TypedProduct[]): OrderFulfillmentType[] =>
  ORDER_FULFILLMENT_TYPES.filter(fulfillmentType =>
    products.every(product => productFulfillmentTypes(product).includes(fulfillmentType)),
  );

/**
 * Services are ordered on their own: the professional arranges the visit with the customer and
 * cannot be counted on to carry products. Lines stored before item types existed are ignored.
 */
export const assertServiceOrderNotMixed = (types: Array<string | null | undefined>): void => {
  if (!types.includes('SERVICE') || !types.includes('PRODUCT')) return;
  throw new HttpError(409, {
    type: 'urn:y4pido:problem:service-order-mixed-items',
    title: 'Incompatible fulfillment',
    detail:
      'Los servicios se piden por separado. Haz un pedido para los servicios y otro para los productos.',
    extensions: { code: 'SERVICE_ORDER_MIXED_ITEMS' },
  });
};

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

  assertServiceOrderNotMixed(products.map(product => product.type));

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
