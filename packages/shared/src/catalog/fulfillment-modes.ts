import type { OrderFulfillmentType } from '../order-status-contract';

/**
 * Canonical catalog fulfillment modes, stored in `product.metadata.serviceMode`.
 * They apply to PRODUCT and SERVICE items alike.
 */
export const CATALOG_FULFILLMENT_MODES = ['DELIVERY', 'PICKUP', 'BOTH'] as const;
export type CatalogFulfillmentMode = (typeof CATALOG_FULFILLMENT_MODES)[number];

/** Metadata keys read for the mode; `serviceMode` wins when both are present. */
export const CATALOG_FULFILLMENT_MODE_KEYS = ['serviceMode', 'service_mode'] as const;

/**
 * Values written by earlier clients. Matching ignores case and treats `-` and spaces as `_`.
 * `local` is the customer app's value for in-store only; it means PICKUP, never both.
 */
export const CATALOG_FULFILLMENT_MODE_ALIASES: Readonly<Record<string, CatalogFulfillmentMode>> = {
  DELIVERY: 'DELIVERY',
  PICKUP: 'PICKUP',
  LOCAL: 'PICKUP',
  BOTH: 'BOTH',
};

const FULFILLMENT_TYPES_BY_MODE: Readonly<
  Record<CatalogFulfillmentMode, readonly OrderFulfillmentType[]>
> = {
  DELIVERY: ['DELIVERY'],
  PICKUP: ['PICKUP'],
  BOTH: ['DELIVERY', 'PICKUP'],
};

/**
 * - `DEFAULT`: no mode stored (absent or null); the item keeps the historical "no restriction".
 * - `EXPLICIT`: a canonical value or a known alias.
 * - `INVALID`: an explicit value nobody recognizes; it enables no fulfillment type.
 */
export type CatalogFulfillmentModeSource = 'DEFAULT' | 'EXPLICIT' | 'INVALID';

export interface CatalogFulfillmentResolution {
  source: CatalogFulfillmentModeSource;
  mode: CatalogFulfillmentMode | null;
  fulfillmentTypes: readonly OrderFulfillmentType[];
  rawValue?: unknown;
}

export const normalizeCatalogFulfillmentMode = (value: unknown): CatalogFulfillmentMode | null => {
  if (typeof value !== 'string') return null;
  const normalized = value
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return CATALOG_FULFILLMENT_MODE_ALIASES[normalized] ?? null;
};

const readModeValue = (metadata: unknown): { present: boolean; value: unknown } => {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return { present: false, value: undefined };
  }

  const record = metadata as Record<string, unknown>;
  for (const key of CATALOG_FULFILLMENT_MODE_KEYS) {
    if (key in record && record[key] !== undefined && record[key] !== null) {
      return { present: true, value: record[key] };
    }
  }

  return { present: false, value: undefined };
};

export const resolveCatalogFulfillmentMode = (metadata: unknown): CatalogFulfillmentResolution => {
  const { present, value } = readModeValue(metadata);
  if (!present) {
    return { source: 'DEFAULT', mode: 'BOTH', fulfillmentTypes: FULFILLMENT_TYPES_BY_MODE.BOTH };
  }

  const mode = normalizeCatalogFulfillmentMode(value);
  if (!mode) {
    return { source: 'INVALID', mode: null, fulfillmentTypes: [], rawValue: value };
  }

  return { source: 'EXPLICIT', mode, fulfillmentTypes: FULFILLMENT_TYPES_BY_MODE[mode] };
};

const SERVICE_FULFILLMENT_TYPES: readonly OrderFulfillmentType[] = ['PICKUP'];

/**
 * Order fulfillment types an item can be ordered with. A SERVICE never travels with a courier:
 * its mode only says where it is performed (the professional goes to the customer, or the
 * customer attends the merchant) and the merchant arranges it by phone, so it is always PICKUP.
 */
export const catalogItemFulfillmentTypes = (
  type: string | null | undefined,
  resolution: CatalogFulfillmentResolution,
): readonly OrderFulfillmentType[] => {
  if (resolution.source === 'INVALID') return resolution.fulfillmentTypes;
  return type === 'SERVICE' ? SERVICE_FULFILLMENT_TYPES : resolution.fulfillmentTypes;
};

/**
 * Normalizes the mode inside metadata before it is stored. Returns `null` when the stored value
 * would be invalid; metadata without a mode is returned unchanged.
 */
export const normalizeCatalogMetadataFulfillmentMode = (
  metadata: Record<string, unknown>,
): Record<string, unknown> | null => {
  const { present, value } = readModeValue(metadata);
  const explicitNull = CATALOG_FULFILLMENT_MODE_KEYS.some(
    key => key in metadata && metadata[key] === null,
  );
  if (!present) {
    if (!explicitNull) return metadata;
    const rest = { ...metadata };
    for (const key of CATALOG_FULFILLMENT_MODE_KEYS) delete rest[key];
    return rest;
  }

  const mode = normalizeCatalogFulfillmentMode(value);
  if (!mode) return null;

  const rest = { ...metadata };
  delete rest.service_mode;
  return { ...rest, serviceMode: mode };
};
