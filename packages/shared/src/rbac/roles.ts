import { HttpError } from '../http/problem';

export type Role = 'ADMIN' | 'MERCHANT' | 'COURIER' | 'CUSTOMER';

export type Permission =
  | 'auth.users:read'
  | 'auth.users:manage'
  | 'auth.sessions:revoke'
  | 'orders:create'
  | 'orders:read'
  | 'orders:manage'
  | 'orders:assign'
  | 'orders:update-status'
  | 'notifications:send'
  | 'notifications:read';

export interface AuthenticatedUser {
  id: string;
  role: Role;
  permissions?: Permission[];
  merchantId?: string;
  courierId?: string;
  email?: string;
}

const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  ADMIN: [
    'auth.users:read',
    'auth.users:manage',
    'auth.sessions:revoke',
    'orders:create',
    'orders:read',
    'orders:manage',
    'orders:assign',
    'orders:update-status',
    'notifications:send',
    'notifications:read'
  ],
  MERCHANT: [
    'auth.users:read',
    'orders:create',
    'orders:read',
    'orders:manage',
    'orders:update-status',
    'notifications:send',
    'notifications:read'
  ],
  COURIER: ['orders:read', 'orders:assign', 'orders:update-status', 'notifications:read'],
  CUSTOMER: ['orders:create', 'orders:read', 'notifications:read']
};

export const listPermissionsForRole = (role: Role): Permission[] => {
  return ROLE_PERMISSIONS[role];
};

export const hasPermission = (user: AuthenticatedUser | undefined, permission: Permission): boolean => {
  if (!user) {
    return false;
  }

  const rolePermissions = ROLE_PERMISSIONS[user.role] ?? [];
  if (rolePermissions.includes(permission)) {
    return true;
  }

  return user.permissions?.includes(permission) ?? false;
};

export const assertPermission = (
  user: AuthenticatedUser | undefined,
  permission: Permission
): void => {
  if (!hasPermission(user, permission)) {
    throw new HttpError(403, {
      title: 'Forbidden',
      detail: `Missing permission: ${permission}`
    });
  }
};
