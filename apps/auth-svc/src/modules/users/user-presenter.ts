import type { CourierReference, EntityReference, UserProfile } from './user-service';

export type UserExpandField = 'merchant' | 'courier';

const userExpandFields = new Set<UserExpandField>(['merchant', 'courier']);

export const parseUserExpand = (value: unknown): Set<UserExpandField> => {
  if (!value) {
    return new Set<UserExpandField>();
  }

  const rawValues = (Array.isArray(value) ? value : String(value).split(',')).map(raw => String(raw));
  const expanded = new Set<UserExpandField>();

  for (const raw of rawValues) {
    const normalized = raw.trim().toLowerCase();
    if (userExpandFields.has(normalized as UserExpandField)) {
      expanded.add(normalized as UserExpandField);
    }
  }

  return expanded;
};

const presentReference = (
  reference: EntityReference | null | undefined,
  expanded: boolean,
): EntityReference | undefined => {
  if (!reference) {
    return undefined;
  }

  if (!expanded) {
    return { id: reference.id };
  }

  return {
    id: reference.id,
    email: reference.email,
    nickname: reference.nickname,
    name: reference.name,
    phone: reference.phone,
  };
};

const presentCourier = (
  courier: CourierReference | null | undefined,
  expanded: boolean,
): CourierReference | undefined => {
  if (!courier) {
    return undefined;
  }

  if (!expanded) {
    return { id: courier.id };
  }

  return {
    id: courier.id,
    name: courier.name ?? undefined,
    user: courier.user ? presentReference(courier.user, true) : undefined,
  };
};

export type UserResponse = Pick<
  UserProfile,
  'id' | 'email' | 'nickname' | 'phone' | 'isActive' | 'roles' | 'permissions'
> & {
  merchant?: EntityReference;
  courier?: CourierReference;
  createdAt: string;
  updatedAt: string;
};

export const presentUser = (profile: UserProfile, expand: Set<UserExpandField>): UserResponse => ({
  id: profile.id,
  email: profile.email,
  nickname: profile.nickname,
  phone: profile.phone,
  isActive: profile.isActive,
  merchant: presentReference(profile.merchant, expand.has('merchant')),
  courier: presentCourier(profile.courier, expand.has('courier')),
  roles: profile.roles,
  permissions: profile.permissions,
  createdAt: profile.createdAt.toISOString(),
  updatedAt: profile.updatedAt.toISOString(),
});
