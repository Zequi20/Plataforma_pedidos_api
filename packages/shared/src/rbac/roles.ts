import { HttpError } from '../http/problem';

export type RoleName = 'ADMIN' | 'MERCHANT' | 'COURIER' | 'CUSTOMER';

export type Permission =
  | 'auth.users:read'
  | 'auth.users:manage'
  | 'auth.couriers:read'
  | 'auth.couriers:manage'
  | 'auth.merchants:manage'
  | 'auth.sessions:revoke'
  | 'orders:create'
  | 'orders:read'
  | 'orders:manage'
  | 'orders:assign'
  | 'orders:respond-offer'
  | 'orders:update-items'
  | 'orders:update-estimate'
  | 'orders:update-status'
  | 'products:create'
  | 'products:read'
  | 'products:update'
  | 'notifications:send'
  | 'notifications:read'
  // Logistics distribution (external shipments from carriers such as Fixy).
  | 'logistics:manage'
  | 'logistics:read'
  | 'logistics:execute';

export interface AuthenticatedUser {
  id: number;
  role: RoleName;
  roles: RoleName[];
  permissions: Permission[];
  merchantId?: number;
  courierId?: number;
  email?: string;
}

const ROLE_PERMISSIONS: Record<RoleName, Permission[]> = {
  ADMIN: [
    'auth.users:read',
    'auth.users:manage',
    'auth.couriers:read',
    'auth.couriers:manage',
    'auth.merchants:manage',
    'auth.sessions:revoke',
    'orders:create',
    'orders:read',
    'orders:manage',
    'orders:assign',
    'orders:respond-offer',
    'orders:update-items',
    'orders:update-estimate',
    'orders:update-status',
    'products:create',
    'products:read',
    'products:update',
    'notifications:send',
    'notifications:read',
    'logistics:manage',
    'logistics:read',
    'logistics:execute',
  ],
  MERCHANT: [
    'auth.users:read',
    'auth.couriers:read',
    'auth.merchants:manage',
    'orders:create',
    'orders:read',
    'orders:manage',
    'orders:assign',
    'orders:update-items',
    'orders:update-estimate',
    'orders:update-status',
    'products:create',
    'products:read',
    'products:update',
    'notifications:send',
    'notifications:read',
  ],
  COURIER: [
    'orders:read',
    'orders:respond-offer',
    'orders:update-estimate',
    'orders:update-status',
    'products:read',
    'notifications:read',
    'logistics:read',
    'logistics:execute',
  ],
  CUSTOMER: [
    'auth.users:read',
    'orders:create',
    'orders:read',
    'orders:update-items',
    'products:read',
    'notifications:read',
  ],
};

export const listPermissionsForRole = (role: RoleName): Permission[] => {
  return [...(ROLE_PERMISSIONS[role] ?? [])];
};

export const listPermissionsForRoles = (roles: RoleName[]): Permission[] => {
  const unique = new Set<Permission>();

  for (const role of roles) {
    const permissions = ROLE_PERMISSIONS[role];
    if (!permissions) continue;
    for (const permission of permissions) {
      unique.add(permission);
    }
  }

  return Array.from(unique);
};

export const hasPermission = (
  user: AuthenticatedUser | undefined,
  permission: Permission,
): boolean => {
  if (!user) {
    return false;
  }

  const derived = listPermissionsForRoles(user.roles ?? [user.role]);
  if (derived.includes(permission)) {
    return true;
  }

  return user.permissions?.includes(permission) ?? false;
};

export const assertPermission = (
  user: AuthenticatedUser | undefined,
  permission: Permission,
): void => {
  if (!hasPermission(user, permission)) {
    throw new HttpError(403, {
      title: 'Forbidden',
      detail: `Missing permission: ${permission}`,
    });
  }
};
