import type { AuthenticatedUser } from '@apipedidos/shared';
import { describe, expect, it } from 'vitest';

import { availabilityFiltersForActor } from '../src/modules/products/product-visibility';

const actor = (role: AuthenticatedUser['role']): AuthenticatedUser => ({
  id: 1,
  role,
  roles: [role],
  permissions: ['products:read'],
});

describe('catalog visibility', () => {
  it('shows customer-facing states but always hides inactive items', () => {
    expect(
      availabilityFiltersForActor(actor('CUSTOMER'), {
        available: true,
        availabilityStatus: 'INACTIVE',
      }),
    ).toEqual({
      available: undefined,
      availabilityStatus: undefined,
      customerCatalogVisibleOnly: true,
    });
  });

  it('keeps merchant availability filters unchanged', () => {
    expect(
      availabilityFiltersForActor(actor('MERCHANT'), {
        available: false,
        availabilityStatus: 'PAUSED',
      }),
    ).toEqual({ available: false, availabilityStatus: 'PAUSED' });
  });
});
