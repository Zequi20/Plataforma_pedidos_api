import { Prisma } from '#prisma/client';
import { resolveCatalogFulfillmentMode, type CatalogFulfillmentMode } from '@apipedidos/shared';

import type { CatalogItemType, ProductSnapshot } from '../products/products-client';

/** Service attributes copied from the catalog when the line was ordered (F01 snapshot). */
export interface OrderLineServiceAttributes {
  durationMinutes?: number;
  requiresAppointment?: boolean;
}

/**
 * One order line. A line keeps the price it was ordered at: adding units at another price
 * creates a new line, so earlier units are never repriced (H07).
 */
export interface OrderItemInput {
  lineId?: number;
  productId: number;
  sku?: string;
  name: string;
  quantity: number;
  unitPrice: number;
  type?: CatalogItemType;
  fulfillmentMode?: CatalogFulfillmentMode;
  serviceAttributes?: OrderLineServiceAttributes;
}

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const readServiceAttributes = (
  metadata: Record<string, unknown> | null,
): OrderLineServiceAttributes | undefined => {
  if (!metadata) return undefined;
  const duration = Number(metadata.durationMinutes ?? metadata.duration);
  const appointment = metadata.requiresAppointment;
  const attributes: OrderLineServiceAttributes = {
    ...(Number.isInteger(duration) && duration > 0 ? { durationMinutes: duration } : {}),
    ...(typeof appointment === 'boolean' ? { requiresAppointment: appointment } : {}),
  };
  return Object.keys(attributes).length > 0 ? attributes : undefined;
};

export const orderItemFromProduct = (
  product: ProductSnapshot,
  quantity: number,
): OrderItemInput => {
  const resolution = resolveCatalogFulfillmentMode(product.metadata);
  const serviceAttributes =
    product.type === 'SERVICE' ? readServiceAttributes(product.metadata) : undefined;
  return {
    productId: product.id,
    sku: product.sku,
    name: product.name,
    quantity,
    unitPrice: product.price,
    type: product.type,
    ...(resolution.mode ? { fulfillmentMode: resolution.mode } : {}),
    ...(serviceAttributes ? { serviceAttributes } : {}),
  };
};

export const lineTotal = (item: Pick<OrderItemInput, 'unitPrice' | 'quantity'>): Prisma.Decimal =>
  new Prisma.Decimal(item.unitPrice).mul(item.quantity);

export const calculateItemsSubtotal = (items: OrderItemInput[]): Prisma.Decimal =>
  items.reduce((sum, item) => sum.add(lineTotal(item)), new Prisma.Decimal(0));

const serializeItem = (item: OrderItemInput, lineId: number): JsonRecord => ({
  lineId,
  productId: item.productId,
  sku: item.sku ?? null,
  name: item.name,
  quantity: item.quantity,
  unitPrice: item.unitPrice,
  ...(item.type ? { type: item.type } : {}),
  ...(item.fulfillmentMode ? { fulfillmentMode: item.fulfillmentMode } : {}),
  ...(item.serviceAttributes ? { serviceAttributes: item.serviceAttributes } : {}),
});

export const serializeOrderItems = (items: OrderItemInput[]): Prisma.InputJsonValue =>
  items.map((item, index) => serializeItem(item, item.lineId ?? index + 1)) as Prisma.JsonArray;

/** Lines stored before line ids existed are identified by their 1-based position. */
export const storedLineId = (item: unknown, index: number): number => {
  const lineId = isRecord(item) ? Number(item.lineId) : Number.NaN;
  return Number.isInteger(lineId) && lineId > 0 ? lineId : index + 1;
};

const sameSnapshot = (stored: JsonRecord, incoming: OrderItemInput): boolean =>
  Number(stored.productId) === incoming.productId &&
  new Prisma.Decimal(Number(stored.unitPrice)).equals(incoming.unitPrice) &&
  stored.name === incoming.name &&
  (stored.sku ?? null) === (incoming.sku ?? null) &&
  (stored.type ?? null) === (incoming.type ?? null) &&
  (stored.fulfillmentMode ?? null) === (incoming.fulfillmentMode ?? null) &&
  JSON.stringify(stored.serviceAttributes ?? null) ===
    JSON.stringify(incoming.serviceAttributes ?? null);

/**
 * Adds lines to a stored order. Stored lines are copied untouched (including fields this
 * version does not know). Units at an identical snapshot are added to that line; any other
 * snapshot becomes a new line with the next line id.
 */
export const appendOrderItems = (
  storedItems: Prisma.JsonValue,
  incomingItems: OrderItemInput[],
): { items: Prisma.InputJsonValue; addedLines: JsonRecord[] } => {
  const stored = Array.isArray(storedItems) ? storedItems : [];
  const merged: unknown[] = stored.map((item, index) =>
    isRecord(item) ? { ...item, lineId: storedLineId(item, index) } : item,
  );
  let nextLineId =
    merged.reduce<number>((max, item, index) => Math.max(max, storedLineId(item, index)), 0) + 1;
  const addedLines: JsonRecord[] = [];

  for (const incoming of incomingItems) {
    const target = [...merged]
      .reverse()
      .find((item): item is JsonRecord => isRecord(item) && sameSnapshot(item, incoming));
    if (target) {
      target.quantity = Number(target.quantity) + incoming.quantity;
      addedLines.push(serializeItem(incoming, Number(target.lineId)));
      continue;
    }

    const line = serializeItem(incoming, nextLineId);
    nextLineId += 1;
    merged.push(line);
    addedLines.push(line);
  }

  return { items: merged as Prisma.InputJsonValue, addedLines };
};

export interface OrderItemResponse {
  lineId: number;
  productId: number;
  sku?: string | null;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: string | null;
  type: CatalogItemType | null;
  fulfillmentMode: CatalogFulfillmentMode | null;
  serviceAttributes: OrderLineServiceAttributes | null;
}

export const presentOrderItems = (items: Prisma.JsonValue): OrderItemResponse[] => {
  if (!Array.isArray(items)) return [];

  return items.flatMap((item, index) => {
    if (!isRecord(item)) return [];
    const quantity = Number(item.quantity);
    const unitPrice = Number(item.unitPrice);
    const valid = Number.isFinite(quantity) && Number.isFinite(unitPrice);
    return [
      {
        ...item,
        lineId: storedLineId(item, index),
        productId: Number(item.productId),
        sku: typeof item.sku === 'string' ? item.sku : null,
        name: typeof item.name === 'string' ? item.name : '',
        quantity,
        unitPrice,
        lineTotal: valid ? lineTotal({ quantity, unitPrice }).toString() : null,
        type: item.type === 'PRODUCT' || item.type === 'SERVICE' ? item.type : null,
        fulfillmentMode:
          item.fulfillmentMode === 'DELIVERY' ||
          item.fulfillmentMode === 'PICKUP' ||
          item.fulfillmentMode === 'BOTH'
            ? item.fulfillmentMode
            : null,
        serviceAttributes: isRecord(item.serviceAttributes)
          ? (item.serviceAttributes as OrderLineServiceAttributes)
          : null,
      },
    ];
  });
};
