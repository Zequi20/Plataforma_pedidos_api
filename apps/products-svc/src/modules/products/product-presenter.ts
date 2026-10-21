import type { Product } from '#prisma/client';
import {
  catalogItemFulfillmentTypes,
  resolveCatalogFulfillmentMode,
  type CatalogFulfillmentMode,
  type CatalogFulfillmentModeSource,
  type OrderFulfillmentType,
} from '@apipedidos/shared';

export interface MerchantReference {
  id: number;
  name?: string;
  contactEmail?: string | null;
  deliveryCost?: number;
  isOpen?: boolean;
  metadata?: Record<string, unknown> | null;
}

export interface ProductReferenceLookup {
  merchants?: Record<number, MerchantReference>;
}

export interface ProductResponse {
  id: number;
  merchantId: string;
  catalogNumber: number;
  merchant?: MerchantReference;
  type: Product['type'];
  sku: string;
  name: string;
  description?: string | null;
  price: number;
  currency: string;
  available: boolean;
  availabilityStatus: Product['availabilityStatus'];
  metadata?: Record<string, unknown> | null;
  /**
   * Fulfillment resolved with the shared contract; metadata keeps the stored value. For a SERVICE,
   * `mode` says where it is performed and `fulfillmentTypes` is always PICKUP.
   */
  fulfillment: {
    mode: CatalogFulfillmentMode | null;
    source: CatalogFulfillmentModeSource;
    fulfillmentTypes: OrderFulfillmentType[];
  };
  createdAt: string;
  updatedAt: string;
}

const resolveMerchantReference = (
  merchantId: number,
  map?: Record<number, MerchantReference>,
): MerchantReference => {
  return map?.[merchantId] ?? { id: merchantId };
};

const presentFulfillment = (
  type: Product['type'],
  metadata: unknown,
): ProductResponse['fulfillment'] => {
  const resolution = resolveCatalogFulfillmentMode(metadata);
  return {
    mode: resolution.mode,
    source: resolution.source,
    fulfillmentTypes: [...catalogItemFulfillmentTypes(type, resolution)],
  };
};

export const presentProduct = (
  product: Product,
  refs?: ProductReferenceLookup,
): ProductResponse => {
  const response: ProductResponse = {
    id: product.id,
    merchantId: product.merchantId.toString(),
    catalogNumber: product.catalogNumber,
    type: product.type,
    sku: product.sku,
    name: product.name,
    description: product.description,
    price: Number(product.price),
    currency: product.currency,
    available: product.available,
    availabilityStatus: product.availabilityStatus,
    metadata: product.metadata as Record<string, unknown> | null,
    fulfillment: presentFulfillment(product.type, product.metadata),
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  };

  if (refs) {
    response.merchant = resolveMerchantReference(product.merchantId, refs.merchants);
  }

  return response;
};

export const presentProducts = (
  products: Product[],
  refs?: ProductReferenceLookup,
): ProductResponse[] => {
  return products.map(product => presentProduct(product, refs));
};
