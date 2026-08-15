import type { Logger } from '@apipedidos/shared';
import { HttpError } from '@apipedidos/shared';

import { env } from '../../env';

export type ProductAvailabilityStatus = 'AVAILABLE' | 'PAUSED' | 'OUT_OF_STOCK' | 'INACTIVE';
export type CatalogItemType = 'PRODUCT' | 'SERVICE';

interface ProductResponse {
  id: number;
  merchantId: string;
  type?: string;
  sku: string;
  name: string;
  price: number;
  currency: string;
  available: boolean;
  availabilityStatus?: string;
  metadata?: unknown;
}

export interface ProductSnapshot {
  id: number;
  merchantId: number;
  type: CatalogItemType;
  sku: string;
  name: string;
  price: number;
  currency: string;
  available: boolean;
  availabilityStatus: ProductAvailabilityStatus;
  metadata: Record<string, unknown> | null;
}

export const isProductPurchasable = (
  product: Pick<ProductSnapshot, 'available' | 'availabilityStatus'>,
): boolean => product.available && product.availabilityStatus === 'AVAILABLE';

const resolveAvailabilityStatus = (data: ProductResponse): ProductAvailabilityStatus => {
  if (
    data.availabilityStatus === 'AVAILABLE' ||
    data.availabilityStatus === 'PAUSED' ||
    data.availabilityStatus === 'OUT_OF_STOCK' ||
    data.availabilityStatus === 'INACTIVE'
  ) {
    return data.availabilityStatus;
  }

  return data.available ? 'AVAILABLE' : 'PAUSED';
};

const resolveMetadata = (data: ProductResponse): Record<string, unknown> | null => {
  if (!data.metadata || typeof data.metadata !== 'object' || Array.isArray(data.metadata)) {
    return null;
  }

  return data.metadata as Record<string, unknown>;
};

export class ProductsClient {
  constructor(private readonly logger: Logger) {}

  private buildUrl(path: string): string {
    const base = env.PRODUCTS_SVC_BASE_URL.replace(/\/$/, '');
    return `${base}${path}`;
  }

  async getProductById(productId: number, authorization: string): Promise<ProductSnapshot | null> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), env.PRODUCTS_SVC_TIMEOUT_MS);

    try {
      const response = await fetch(this.buildUrl(`/products/${productId}`), {
        method: 'GET',
        headers: {
          authorization,
        },
        signal: controller.signal,
      });

      if (response.status === 404) {
        return null;
      }

      if (response.status === 401) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'Session is not authorized to read products',
        });
      }

      if (response.status === 403) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Not authorized to read products',
        });
      }

      if (!response.ok) {
        this.logger.error({ status: response.status }, 'Products service error');
        throw new HttpError(502, {
          title: 'Catalog unavailable',
          detail: 'Failed to fetch product details',
        });
      }

      const data = (await response.json()) as ProductResponse;
      const merchantId = Number(data.merchantId);

      if (!Number.isFinite(merchantId)) {
        this.logger.error(
          { productId, merchantId: data.merchantId },
          'Invalid merchant id from catalog',
        );
        throw new HttpError(502, {
          title: 'Catalog unavailable',
          detail: 'Product data is invalid',
        });
      }

      return {
        id: data.id,
        merchantId,
        type: data.type === 'SERVICE' ? 'SERVICE' : 'PRODUCT',
        sku: data.sku,
        name: data.name,
        price: data.price,
        currency: data.currency,
        available: data.available,
        availabilityStatus: resolveAvailabilityStatus(data),
        metadata: resolveMetadata(data),
      };
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        this.logger.error({ productId }, 'Products service timeout');
        throw new HttpError(503, {
          title: 'Catalog unavailable',
          detail: 'Products service timed out',
        });
      }

      if (error instanceof HttpError) {
        throw error;
      }

      this.logger.error({ error }, 'Products service request failed');
      throw new HttpError(503, {
        title: 'Catalog unavailable',
        detail: 'Products service request failed',
      });
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
