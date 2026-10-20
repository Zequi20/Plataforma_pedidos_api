import { OrderFulfillmentType, Prisma } from '#prisma/client';
import { HttpError, OPERATING_CURRENCY, isSupportedCurrency } from '@apipedidos/shared';

import type { AuthClient, MerchantReference } from '../auth/auth-client';
import {
  isProductPurchasable,
  type ProductSnapshot,
  type ProductsClient,
} from '../products/products-client';
import { assertOrderFulfillmentCompatibility } from './order-fulfillment';
import { unavailableCatalogItemsError } from './order-errors';
import {
  calculateItemsSubtotal,
  lineTotal,
  orderItemFromProduct,
  type OrderItemInput,
} from './order-items';

export interface QuoteItemRequest {
  productId: number;
  quantity: number;
  sku?: string;
  name?: string;
  /** Unit price the customer saw; compared, never used as the price. */
  unitPrice?: number;
}

/** Amounts the customer accepted. Every field present is compared with the current quote. */
export interface AcceptedAmounts {
  subtotal?: number;
  deliveryFee?: number;
  total?: number;
  currency?: string;
}

export interface CatalogQuoteLine {
  productId: number;
  sku: string;
  name: string;
  type: OrderItemInput['type'];
  fulfillmentMode: OrderItemInput['fulfillmentMode'] | null;
  quantity: number;
  unitPrice: number;
  lineTotal: string;
}

export interface CatalogQuote {
  merchantId: number;
  fulfillmentType: OrderFulfillmentType;
  currency: string;
  lines: CatalogQuoteLine[];
  subtotal: string;
  deliveryFee: string;
  total: string;
  /** Availability is a catalog status; nothing is reserved until the merchant confirms (F05). */
  stockReservation: 'NONE';
  quotedAt: string;
}

export interface ResolvedCatalogQuote {
  quote: CatalogQuote;
  items: OrderItemInput[];
  products: ProductSnapshot[];
  merchant: MerchantReference;
}

export interface AmountChange {
  field: 'unitPrice' | 'subtotal' | 'deliveryFee' | 'total' | 'currency';
  productId?: number;
  accepted: string;
  current: string;
}

const normalizeCurrency = (currency?: string): string | undefined => {
  const trimmed = currency?.trim();
  return trimmed ? trimmed.toUpperCase() : undefined;
};

const sameAmount = (accepted: number, current: Prisma.Decimal | number): boolean =>
  new Prisma.Decimal(accepted).equals(current);

export const merchantUnavailableError = (
  merchantId: number,
  reason: 'NOT_FOUND' | 'CLOSED',
): HttpError =>
  new HttpError(409, {
    type:
      reason === 'CLOSED'
        ? 'urn:y4pido:problem:merchant-closed'
        : 'urn:y4pido:problem:merchant-unavailable',
    title: reason === 'CLOSED' ? 'Merchant closed' : 'Merchant unavailable',
    detail:
      reason === 'CLOSED'
        ? 'El comercio no está recibiendo pedidos en este momento. Tu carrito se conserva.'
        : 'El comercio ya no está disponible. Tu carrito se conserva.',
    extensions: {
      code: reason === 'CLOSED' ? 'MERCHANT_CLOSED' : 'MERCHANT_NOT_FOUND',
      merchantId,
    },
  });

// Y4pido operates only in PYG; items stored in another currency stay listed but cannot be ordered.
export const unsupportedCurrencyError = (currency: string): HttpError =>
  new HttpError(409, {
    type: 'urn:y4pido:problem:currency-not-supported',
    title: 'Currency not supported',
    detail: `Los pedidos solo se aceptan en ${OPERATING_CURRENCY}; ${currency} no está admitida.`,
    extensions: {
      code: 'CURRENCY_NOT_SUPPORTED',
      currency,
      supportedCurrencies: [OPERATING_CURRENCY],
    },
  });

/** A missing or failed lookup is never treated as an open merchant (H06). */
export const loadOpenMerchant = async (
  authClient: AuthClient,
  merchantId: number,
): Promise<MerchantReference> => {
  const references = await authClient.lookupReferences({ merchantIds: [merchantId] });
  const merchant = references.merchants.find(candidate => candidate.id === merchantId);
  if (!merchant) throw merchantUnavailableError(merchantId, 'NOT_FOUND');
  if (merchant.isOpen !== true) throw merchantUnavailableError(merchantId, 'CLOSED');
  return merchant;
};

const loadProducts = async (
  items: QuoteItemRequest[],
  productsClient: ProductsClient,
  authorization: string,
): Promise<Map<number, ProductSnapshot>> => {
  const ids = Array.from(new Set(items.map(item => item.productId)));
  const results = await Promise.all(
    ids.map(async id => ({ id, product: await productsClient.getProductById(id, authorization) })),
  );
  const missing = results.filter(result => !result.product).map(result => result.id);
  if (missing.length > 0) {
    throw unavailableCatalogItemsError(
      missing.map(productId => ({ productId, availabilityStatus: 'NOT_FOUND' })),
    );
  }
  return new Map(results.map(result => [result.id, result.product!] as const));
};

/** Validates catalog items and returns line snapshots priced by the catalog, never the client. */
export const validateCatalogItems = async (
  items: QuoteItemRequest[],
  merchantId: number,
  requestedCurrency: string | undefined,
  productsClient: ProductsClient,
  authorization: string,
): Promise<{ items: OrderItemInput[]; currency: string; products: ProductSnapshot[] }> => {
  const productMap = await loadProducts(items, productsClient, authorization);
  const products = Array.from(productMap.values());

  const unavailable = products.filter(product => !isProductPurchasable(product));
  if (unavailable.length > 0) {
    throw unavailableCatalogItemsError(
      unavailable.map(product => ({
        productId: product.id,
        name: product.name,
        availabilityStatus: product.availabilityStatus,
      })),
    );
  }

  const wrongMerchant = products.filter(product => product.merchantId !== merchantId);
  if (wrongMerchant.length > 0) {
    throw new HttpError(409, {
      title: 'Invalid items',
      detail: `Catalog items do not belong to merchant ${merchantId}: ${wrongMerchant
        .map(product => product.id)
        .join(', ')}`,
    });
  }

  const productCurrencies = Array.from(
    new Set(products.map(product => product.currency.toUpperCase())),
  );
  if (productCurrencies.length > 1) {
    throw new HttpError(409, {
      title: 'Mixed currency',
      detail: 'All order items must use the same currency',
      extensions: { code: 'MIXED_CURRENCY', currencies: productCurrencies },
    });
  }

  const normalizedCurrency = normalizeCurrency(requestedCurrency);
  if (normalizedCurrency && !isSupportedCurrency(normalizedCurrency)) {
    throw unsupportedCurrencyError(normalizedCurrency);
  }
  const unsupported = productCurrencies.find(code => !isSupportedCurrency(code));
  if (unsupported) {
    throw unsupportedCurrencyError(unsupported);
  }
  const currency = productCurrencies[0] ?? normalizedCurrency ?? OPERATING_CURRENCY;
  if (normalizedCurrency && normalizedCurrency !== currency) {
    throw new HttpError(409, {
      title: 'Currency mismatch',
      detail: `Order currency ${normalizedCurrency} does not match catalog currency ${currency}`,
      extensions: { code: 'CURRENCY_MISMATCH', currency },
    });
  }

  const validated = items.map(item => {
    const product = productMap.get(item.productId)!;
    if (item.sku && item.sku !== product.sku) {
      throw new HttpError(409, {
        title: 'Invalid items',
        detail: `SKU mismatch for catalog item ${item.productId}`,
      });
    }
    if (item.name && item.name !== product.name) {
      throw new HttpError(409, {
        title: 'Invalid items',
        detail: `Name mismatch for catalog item ${item.productId}`,
      });
    }
    return orderItemFromProduct(product, item.quantity);
  });

  return { items: validated, currency, products };
};

export const toQuoteLines = (items: OrderItemInput[]): CatalogQuoteLine[] =>
  items.map(item => ({
    productId: item.productId,
    sku: item.sku ?? '',
    name: item.name,
    type: item.type,
    fulfillmentMode: item.fulfillmentMode ?? null,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    lineTotal: lineTotal(item).toString(),
  }));

/**
 * Builds the authoritative quote for a catalog order: catalog prices, merchant fee, merchant
 * open for both delivery and pickup, compatible fulfillment and a coherent currency.
 */
export const buildCatalogQuote = async (
  request: {
    merchantId: number;
    fulfillmentType: OrderFulfillmentType;
    items: QuoteItemRequest[];
    currency?: string;
  },
  deps: {
    productsClient: ProductsClient;
    authClient: AuthClient;
    authorization: string;
  },
): Promise<ResolvedCatalogQuote> => {
  const [merchantResult, validatedResult] = await Promise.allSettled([
    loadOpenMerchant(deps.authClient, request.merchantId),
    validateCatalogItems(
      request.items,
      request.merchantId,
      request.currency,
      deps.productsClient,
      deps.authorization,
    ),
  ]);
  // A closed or missing merchant is reported before item problems, whichever finished first.
  if (merchantResult.status === 'rejected') throw merchantResult.reason;
  if (validatedResult.status === 'rejected') throw validatedResult.reason;
  const merchant = merchantResult.value;
  const validated = validatedResult.value;
  assertOrderFulfillmentCompatibility(validated.products, request.fulfillmentType);

  let deliveryFee = new Prisma.Decimal(0);
  if (request.fulfillmentType === OrderFulfillmentType.DELIVERY) {
    if (typeof merchant.deliveryCost !== 'number' || !Number.isFinite(merchant.deliveryCost)) {
      throw new HttpError(503, {
        title: 'Delivery fee unavailable',
        detail: 'The merchant delivery fee could not be resolved',
        extensions: { code: 'DELIVERY_FEE_UNAVAILABLE' },
      });
    }
    deliveryFee = new Prisma.Decimal(merchant.deliveryCost);
  }

  const subtotal = calculateItemsSubtotal(validated.items);
  return {
    merchant,
    items: validated.items,
    products: validated.products,
    quote: {
      merchantId: request.merchantId,
      fulfillmentType: request.fulfillmentType,
      currency: validated.currency,
      lines: toQuoteLines(validated.items),
      subtotal: subtotal.toString(),
      deliveryFee: deliveryFee.toString(),
      total: subtotal.add(deliveryFee).toString(),
      stockReservation: 'NONE',
      quotedAt: new Date().toISOString(),
    },
  };
};

/** Lists every accepted amount that differs from the current quote. */
export const diffAcceptedAmounts = (
  quote: Pick<CatalogQuote, 'subtotal' | 'deliveryFee' | 'total' | 'currency'> & {
    lines: Array<Pick<CatalogQuoteLine, 'productId' | 'unitPrice'>>;
  },
  accepted: AcceptedAmounts | undefined,
  requestedItems: Array<Pick<QuoteItemRequest, 'productId' | 'unitPrice'>>,
): AmountChange[] => {
  const changes: AmountChange[] = [];
  for (const item of requestedItems) {
    const line = quote.lines.find(candidate => candidate.productId === item.productId);
    if (item.unitPrice !== undefined && line && !sameAmount(item.unitPrice, line.unitPrice)) {
      changes.push({
        field: 'unitPrice',
        productId: item.productId,
        accepted: new Prisma.Decimal(item.unitPrice).toString(),
        current: new Prisma.Decimal(line.unitPrice).toString(),
      });
    }
  }

  for (const field of ['subtotal', 'deliveryFee', 'total'] as const) {
    const value = accepted?.[field];
    if (value !== undefined && !sameAmount(value, new Prisma.Decimal(quote[field]))) {
      changes.push({
        field,
        accepted: new Prisma.Decimal(value).toString(),
        current: quote[field],
      });
    }
  }

  const acceptedCurrency = normalizeCurrency(accepted?.currency);
  if (acceptedCurrency && acceptedCurrency !== quote.currency) {
    changes.push({ field: 'currency', accepted: acceptedCurrency, current: quote.currency });
  }

  return changes;
};

export const amountsChangedError = (
  changes: AmountChange[],
  current: object & { deliveryFee: string },
  key: 'quote' | 'preview' = 'quote',
): HttpError =>
  new HttpError(409, {
    type: 'urn:y4pido:problem:order-amounts-changed',
    title: 'Order amounts changed',
    detail:
      'Los importes cambiaron desde que los aceptaste. Revisa el nuevo total y confírmalo para continuar.',
    extensions: {
      code: 'ORDER_AMOUNTS_CHANGED',
      changes,
      [key]: current,
      // Kept for app versions that read the delivery fee from this conflict.
      deliveryFee: Number(current.deliveryFee),
    },
  });

export const acceptedAmountsRequiredError = (
  current: object,
  key: 'quote' | 'preview' = 'quote',
): HttpError =>
  new HttpError(428, {
    type: 'urn:y4pido:problem:accepted-amounts-required',
    title: 'Accepted amounts required',
    detail: 'Confirma el total mostrado antes de enviar el pedido.',
    extensions: { code: 'ACCEPTED_AMOUNTS_REQUIRED', [key]: current },
  });
