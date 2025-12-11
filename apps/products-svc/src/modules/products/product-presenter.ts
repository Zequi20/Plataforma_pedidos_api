import type { Product } from '#prisma/client';

export interface ProductResponse {
  id: string;
  merchantId: string;
  sku: string;
  name: string;
  description?: string | null;
  price: number;
  currency: string;
  available: boolean;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export const presentProduct = (product: Product): ProductResponse => {
  return {
    id: product.id,
    merchantId: product.merchantId,
    sku: product.sku,
    name: product.name,
    description: product.description,
    price: Number(product.price),
    currency: product.currency,
    available: product.available,
    metadata: product.metadata as Record<string, unknown> | null,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString()
  };
};

export const presentProducts = (products: Product[]): ProductResponse[] => {
  return products.map(presentProduct);
};
