import { describe, expect, it } from 'vitest';

import { isSupportedCurrency, OPERATING_CURRENCY } from '../src/money/currency';

describe('currency policy (H12)', () => {
  it('accepts only PYG, ignoring case and spaces', () => {
    expect(OPERATING_CURRENCY).toBe('PYG');
    expect(isSupportedCurrency('PYG')).toBe(true);
    expect(isSupportedCurrency(' pyg ')).toBe(true);
    expect(isSupportedCurrency('USD')).toBe(false);
    expect(isSupportedCurrency('')).toBe(false);
  });
});
