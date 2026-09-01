import { describe, expect, it } from 'vitest';

import { hasPermission, listPermissionsForRole } from '@apipedidos/shared';

describe('RBAC role permissions', () => {
  it('allows merchants to manage their merchant profile', () => {
    expect(listPermissionsForRole('MERCHANT')).toContain('auth.merchants:manage');
  });

  it('reserves global courier management for administrators', () => {
    expect(listPermissionsForRole('ADMIN')).toContain('auth.couriers:manage');
    expect(listPermissionsForRole('MERCHANT')).not.toContain('auth.couriers:manage');
    expect(listPermissionsForRole('COURIER')).not.toContain('auth.couriers:manage');
    expect(listPermissionsForRole('CUSTOMER')).not.toContain('auth.couriers:manage');
  });

  it('allows administrators and merchants to read the universal courier pool', () => {
    expect(listPermissionsForRole('ADMIN')).toContain('auth.couriers:read');
    expect(listPermissionsForRole('MERCHANT')).toContain('auth.couriers:read');
    expect(listPermissionsForRole('COURIER')).not.toContain('auth.couriers:read');
    expect(listPermissionsForRole('CUSTOMER')).not.toContain('auth.couriers:read');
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

  it('allows couriers to respond to assignment offers', () => {
    expect(listPermissionsForRole('COURIER')).toContain('orders:respond-offer');
    expect(listPermissionsForRole('CUSTOMER')).not.toContain('orders:respond-offer');
    expect(listPermissionsForRole('MERCHANT')).not.toContain('orders:respond-offer');
  });
});
