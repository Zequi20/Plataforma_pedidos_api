import { describe, expect, it } from 'vitest';

import { hasPermission, listPermissionsForRole } from '@apipedidos/shared';

describe('RBAC role permissions', () => {
  it('allows merchants to manage their merchant profile', () => {
    expect(listPermissionsForRole('MERCHANT')).toContain('auth.merchants:manage');
  });

  it('allows only administrators and merchants to manage couriers', () => {
    expect(listPermissionsForRole('ADMIN')).toContain('auth.couriers:manage');
    expect(listPermissionsForRole('MERCHANT')).toContain('auth.couriers:manage');
    expect(listPermissionsForRole('COURIER')).not.toContain('auth.couriers:manage');
    expect(listPermissionsForRole('CUSTOMER')).not.toContain('auth.couriers:manage');
  });

  it('allows merchants to assign orders', () => {
    expect(listPermissionsForRole('MERCHANT')).toContain('orders:assign');
    expect(
      hasPermission(
        {
          id: 1,
          role: 'MERCHANT',
          roles: ['MERCHANT'],
          permissions: [],
        },
        'orders:assign',
      ),
    ).toBe(true);
  });
});
