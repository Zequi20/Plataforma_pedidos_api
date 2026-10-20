import {
  CATALOG_FULFILLMENT_MODES,
  normalizeCatalogMetadataFulfillmentMode,
} from '@apipedidos/shared';
import { z } from 'zod';

export const INVALID_SERVICE_MODE_MESSAGE = `serviceMode must be one of ${CATALOG_FULFILLMENT_MODES.join(
  ', ',
)} (accepted aliases: delivery, pickup, local, both)`;

// Stores serviceMode in its canonical form so orders-svc and the apps read the same value.
export const catalogMetadataSchema = z
  .record(z.string(), z.unknown())
  .transform((metadata, ctx) => {
    const normalized = normalizeCatalogMetadataFulfillmentMode(metadata);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['serviceMode'],
        message: INVALID_SERVICE_MODE_MESSAGE,
      });
      return z.NEVER;
    }
    return normalized;
  });
