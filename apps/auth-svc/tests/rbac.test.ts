import { describe, expect, it } from 'vitest';

import { hasPermission, listPermissionsForRole } from '@apipedidos/shared';

describe('RBAC role permissions', () => {
  it('allows merchants to manage their merchant profile', () => {
    expect(listPermissionsForRole('MERCHANT')).toContain('auth.merchants:manage');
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
