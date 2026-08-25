import type { Product } from '#prisma/client';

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
  createdAt: string;
  updatedAt: string;
}

const resolveMerchantReference = (
  merchantId: number,
  map?: Record<number, MerchantReference>,
): MerchantReference => {
  return map?.[merchantId] ?? { id: merchantId };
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
