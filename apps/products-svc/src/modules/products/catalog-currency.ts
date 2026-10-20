import {
  isSupportedCurrency,
  normalizeCurrencyCode,
  UNSUPPORTED_CURRENCY_MESSAGE,
} from '@apipedidos/shared';
import { z } from 'zod';

// Y4pido operates only in PYG. Stored products in another currency are not rewritten.
export const catalogCurrencySchema = z
  .string()
  .length(3)
  .transform(normalizeCurrencyCode)
  .refine(isSupportedCurrency, { message: UNSUPPORTED_CURRENCY_MESSAGE });
