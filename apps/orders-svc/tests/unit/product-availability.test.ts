import { describe, expect, it } from 'vitest';

import { isProductPurchasable } from '../../src/modules/products/products-client';

describe('order product availability', () => {
  it.each([
    [{ available: true, availabilityStatus: 'AVAILABLE' }, true],
    [{ available: false, availabilityStatus: 'PAUSED' }, false],
    [{ available: true, availabilityStatus: 'OUT_OF_STOCK' }, false],
    [{ available: true, availabilityStatus: 'INACTIVE' }, false],
  ] as const)('evaluates the canonical product state', (product, expected) => {
    expect(isProductPurchasable(product)).toBe(expected);
  });
});
