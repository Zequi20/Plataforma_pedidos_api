/**
 * Y4pido operates only in Paraguayan guaraníes. Catalog prices, merchant delivery fees, custom
 * delivery tariffs and order totals are all PYG. Records stored earlier in another currency are
 * kept as they are (never converted or relabelled) but cannot be ordered.
 */
export const OPERATING_CURRENCY = 'PYG' as const;
export const SUPPORTED_CURRENCIES: readonly string[] = [OPERATING_CURRENCY];

export const normalizeCurrencyCode = (value: string): string => value.trim().toUpperCase();

export const isSupportedCurrency = (value: string): boolean =>
  SUPPORTED_CURRENCIES.includes(normalizeCurrencyCode(value));

export const UNSUPPORTED_CURRENCY_MESSAGE = `Only ${SUPPORTED_CURRENCIES.join(', ')} is supported`;
