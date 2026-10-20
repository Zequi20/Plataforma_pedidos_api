import { describe, expect, it } from 'vitest';

import {
  normalizeCatalogMetadataFulfillmentMode,
  resolveCatalogFulfillmentMode,
} from '../src/catalog/fulfillment-modes';

describe('catalog fulfillment mode contract (H05)', () => {
  it.each([
    ['DELIVERY', 'DELIVERY', ['DELIVERY']],
    ['delivery', 'DELIVERY', ['DELIVERY']],
    ['PICKUP', 'PICKUP', ['PICKUP']],
    ['local', 'PICKUP', ['PICKUP']],
    [' Local ', 'PICKUP', ['PICKUP']],
    ['both', 'BOTH', ['DELIVERY', 'PICKUP']],
    ['BOTH', 'BOTH', ['DELIVERY', 'PICKUP']],
  ])('normalizes %s to %s', (raw, mode, types) => {
    expect(resolveCatalogFulfillmentMode({ serviceMode: raw })).toEqual({
      source: 'EXPLICIT',
      mode,
      fulfillmentTypes: types,
    });
  });

  it('reads the snake_case key used by older clients', () => {
    expect(resolveCatalogFulfillmentMode({ service_mode: 'local' }).mode).toBe('PICKUP');
  });

  it.each([undefined, null, {}, { serviceMode: null }, { other: 'x' }])(
    'keeps absent modes (%j) unrestricted',
    metadata => {
      expect(resolveCatalogFulfillmentMode(metadata)).toMatchObject({
        source: 'DEFAULT',
        fulfillmentTypes: ['DELIVERY', 'PICKUP'],
      });
    },
  );

  it.each(['', 'domicilio', 'pickup-delivery', 42, true, ['PICKUP']])(
    'an explicit unknown value (%j) enables no fulfillment type',
    raw => {
      expect(resolveCatalogFulfillmentMode({ serviceMode: raw })).toEqual({
        source: 'INVALID',
        mode: null,
        fulfillmentTypes: [],
        rawValue: raw,
      });
    },
  );

  it('normalizes metadata before storage and rejects unknown values', () => {
    expect(normalizeCatalogMetadataFulfillmentMode({ service_mode: 'local', a: 1 })).toEqual({
      a: 1,
      serviceMode: 'PICKUP',
    });
    expect(normalizeCatalogMetadataFulfillmentMode({ a: 1 })).toEqual({ a: 1 });
    expect(normalizeCatalogMetadataFulfillmentMode({ serviceMode: null, a: 1 })).toEqual({ a: 1 });
    expect(normalizeCatalogMetadataFulfillmentMode({ serviceMode: 'anywhere' })).toBeNull();
  });
});
