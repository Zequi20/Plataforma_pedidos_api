import { MerchantRole, Prisma, RoleName } from '#prisma/client';
import type { PrismaClient } from '#prisma/client';
import bcrypt from 'bcrypt';
import type { Logger } from 'pino';
import { PrismaClientKnownRequestError } from '#prisma/client/runtime/library.js';

import { HttpError, listPermissionsForRoles, type Permission } from '@apipedidos/shared';

import { RoleRepository } from '../roles/role-repository';
import { MerchantRepository } from '../merchants/merchant-repository';
import { CourierRepository } from '../couriers/courier-repository';
import { UserRepository, type TransactionClient, type UserWithRoles } from './user-repository';

export interface CreateUserInput {
  email: string;
  password: string;
  nickname?: string | null;
  phone?: string | null;
  role?: RoleName;
  merchantId?: number | null;
}

export interface GoogleSignInInput {
  googleSub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

export interface GoogleSignInResult {
  profile: UserProfile;
  isNewUser: boolean;
}

export interface UpdateUserInput {
  email?: string;
  nickname?: string | null;
  phone?: string | null;
  merchantId?: number | null;
}

export interface EntityReference {
  id: number;
  email?: string;
  nickname?: string;
  name?: string;
  phone?: string;
}

export interface CourierReference {
  id: number;
  name?: string;
  user?: EntityReference;
}

export interface UserProfile {
  id: number;
  email: string;
  nickname?: string | null;
  phone?: string | null;
  isActive: boolean;
  merchantId?: number | null;
  courierId?: number | null;
  merchant?: EntityReference | null;
  courier?: CourierReference | null;
  roles: RoleName[];
  permissions: Permission[];
  createdAt: Date;
  updatedAt: Date;
}

const mapUser = (record: UserWithRoles | null): UserProfile | null => {
  if (!record) {
    return null;
  }

  const roles = record.roles.map(entry => entry.role.name);
  const permissions = listPermissionsForRoles(roles);
  const merchantMembership = record.merchantMemberships[0];
  const merchantId = merchantMembership?.merchantId ?? null;
  const courierProfile = roles.includes(RoleName.COURIER) ? record.courierProfile : null;
  const courierId = courierProfile?.id ?? null;
  const merchant = merchantMembership?.merchant
    ? {
        id: merchantMembership.merchant.id,
        name: merchantMembership.merchant.name,
        email: merchantMembership.merchant.contactEmail ?? undefined,
      }
    : null;
  const courier = courierProfile
    ? {
        id: courierProfile.id,
        name: courierProfile.name ?? undefined,
        user: {
          id: record.id,
          email: record.email,
          nickname: record.nickname ?? undefined,
          phone: record.phone ?? undefined,
        },
      }
    : null;

  return {
    id: record.id,
    email: record.email,
    nickname: record.nickname,
    phone: record.phone,
    isActive: record.isActive,
    merchantId: merchantId ?? null,
    courierId,
    merchant,
    courier,
    roles,
    permissions,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  } satisfies UserProfile;
};

export class UserService {
  private readonly userRepository: UserRepository;
  private readonly roleRepository: RoleRepository;
  private readonly merchantRepository: MerchantRepository;
  private readonly courierRepository: CourierRepository;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
  ) {
    this.userRepository = new UserRepository(prisma);
    this.roleRepository = new RoleRepository(prisma);
    this.merchantRepository = new MerchantRepository(prisma);
    this.courierRepository = new CourierRepository(prisma);
  }

  private getClient(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  async registerUser(input: CreateUserInput, client?: TransactionClient): Promise<UserProfile> {
    const db = this.getClient(client);
    const defaultRole = input.role ?? RoleName.CUSTOMER;

    if (defaultRole === RoleName.COURIER && input.merchantId !== undefined) {
      throw new HttpError(400, {
        title: 'Courier must be universal',
        detail: 'Courier users cannot be registered with a merchant association',
      });
    }

    const passwordHash = await bcrypt.hash(input.password, 12);

    try {
      const user = await this.userRepository.create(
        {
          email: input.email,
          passwordHash,
          nickname: input.nickname,
          phone: input.phone,
        },
        db,
      );

      const role = await this.roleRepository.ensureByName(defaultRole, db);
      await this.userRepository.addRole(user.id, role.id, undefined, db);

      if (defaultRole === RoleName.COURIER) {
        await this.courierRepository.ensureForUser(user.id, db);
      }

      if (input.merchantId) {
        const merchant = await this.merchantRepository.findById(input.merchantId, db);
        if (!merchant) {
          throw new HttpError(404, {
            title: 'Merchant not found',
            detail: 'Merchant does not exist',
          });
        }

        await this.merchantRepository.upsertMember(
          input.merchantId,
          user.id,
          MerchantRole.OWNER,
          db,
        );
      }

      const withRoles = await this.userRepository.findWithRolesById(user.id, db);
      return mapUser(withRoles)!;
    } catch (error) {
      if (error instanceof PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new HttpError(409, {
          title: 'Email already registered',
          detail: 'An account with this email already exists',
        });
      }

      this.logger.error({ error }, 'Failed to register user');
      throw error;
    }
  }

  async verifyCredentials(email: string, password: string): Promise<UserProfile> {
    const record = await this.userRepository.findWithRolesByEmail(email);

    if (!record) {
      throw new HttpError(401, {
        title: 'Invalid credentials',
        detail: 'Incorrect email or password',
      });
    }

    if (!record.isActive) {
      throw new HttpError(403, {
        title: 'Account disabled',
        detail: 'User account is inactive',
      });
    }

    // Accounts created through Google have no password until they set one via reset.
    const isValid =
      record.passwordHash !== null && (await bcrypt.compare(password, record.passwordHash));
    if (!isValid) {
      throw new HttpError(401, {
        title: 'Invalid credentials',
        detail: 'Incorrect email or password',
      });
    }

    return mapUser(record)!;
  }

  async signInWithGoogle(
    input: GoogleSignInInput,
    client?: TransactionClient,
  ): Promise<GoogleSignInResult> {
    const db = this.getClient(client);

    if (!input.emailVerified) {
      throw new HttpError(403, {
        title: 'Email not verified',
        detail: 'The Google account email address is not verified',
      });
    }

    const assertActive = (record: UserWithRoles): void => {
      if (!record.isActive) {
        throw new HttpError(403, {
          title: 'Account disabled',
          detail: 'User account is inactive',
        });
      }
    };

    const linked = await this.userRepository.findWithRolesByGoogleSub(input.googleSub, db);
    if (linked) {
      assertActive(linked);
      return { profile: mapUser(linked)!, isNewUser: false };
    }

    const byEmail = await this.userRepository.findWithRolesByEmail(input.email, db);
    if (byEmail) {
      assertActive(byEmail);
      if (byEmail.googleSub && byEmail.googleSub !== input.googleSub) {
        throw new HttpError(409, {
          title: 'Account already linked',
          detail: 'This email is already linked to a different Google account',
        });
      }

      await this.userRepository.linkGoogleAccount(
        byEmail.id,
        { googleSub: input.googleSub, nickname: byEmail.nickname ? undefined : input.name },
        db,
      );
      const refreshed = await this.userRepository.findWithRolesById(byEmail.id, db);
      return { profile: mapUser(refreshed)!, isNewUser: false };
    }

    try {
      const user = await this.userRepository.create(
        {
          email: input.email,
          passwordHash: null,
          googleSub: input.googleSub,
          nickname: input.name ?? null,
        },
        db,
      );
      const role = await this.roleRepository.ensureByName(RoleName.CUSTOMER, db);
      await this.userRepository.addRole(user.id, role.id, undefined, db);

      const created = await this.userRepository.findWithRolesById(user.id, db);
      return { profile: mapUser(created)!, isNewUser: true };
    } catch (error) {
      if (error instanceof PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new HttpError(409, {
          title: 'Account already exists',
          detail: 'An account for this Google identity was created concurrently, retry sign-in',
        });
      }

      this.logger.error({ error }, 'Failed to create Google user');
      throw error;
    }
  }

  async deleteOwnAccount(userId: number, client?: TransactionClient): Promise<Date> {
    const db = this.getClient(client);
    const existing = await this.userRepository.findWithRolesById(userId, db);

    if (!existing || existing.deletedAt) {
      throw new HttpError(404, {
        title: 'User not found',
        detail: 'User does not exist',
      });
    }

    // Staff accounts (merchant owners, couriers, admins) are provisioned by the operation
    // and tied to live orders, so they are removed by an administrator instead.
    const hasStaffRole = existing.roles.some(entry => entry.role.name !== RoleName.CUSTOMER);
    if (hasStaffRole || existing.merchantMemberships.length > 0) {
      throw new HttpError(409, {
        title: 'Account deletion requires support',
        detail: 'Merchant, courier and admin accounts must be deleted by an administrator',
      });
    }

    const deletedAt = new Date();
    await this.userRepository.anonymizeAndDeactivate(userId, deletedAt, db);
    return deletedAt;
  }

  /**
   * Erases an account on behalf of an administrator, for example to resolve a
   * request sent from the public deletion form. Unlike [deleteOwnAccount] it
   * also covers courier and merchant accounts, and it clears the courier
   * profile name. Returns null when the account was already deleted.
   */
  async deleteAccountAsAdmin(userId: number, client?: TransactionClient): Promise<Date | null> {
    const db = this.getClient(client);
    const existing = await this.userRepository.findWithRolesById(userId, db);

    if (!existing) {
      throw new HttpError(404, {
        title: 'User not found',
        detail: 'User does not exist',
      });
    }

    if (existing.deletedAt) {
      return null;
    }

    const deletedAt = new Date();
    await this.userRepository.anonymizeAndDeactivate(userId, deletedAt, db);
    await db.courier.updateMany({
      where: { userId },
      data: { name: null, metadata: Prisma.DbNull, available: false },
    });
    return deletedAt;
  }

  /** Id of the active account that uses [email], or null when there is none. */
  async findActiveUserIdByEmail(email: string, client?: TransactionClient): Promise<number | null> {
    const user = await this.userRepository.findByEmail(email, client);
    if (!user || user.deletedAt || !user.isActive) {
      return null;
    }
    return user.id;
  }

  async getUserProfileById(id: number, client?: TransactionClient): Promise<UserProfile | null> {
    const record = await this.userRepository.findWithRolesById(id, client);
    return mapUser(record);
  }

  async getUserProfileByEmail(
    email: string,
    client?: TransactionClient,
  ): Promise<UserProfile | null> {
    const record = await this.userRepository.findWithRolesByEmail(email, client);
    return mapUser(record);
  }

  async ensureUserProfileById(id: number, client?: TransactionClient): Promise<UserProfile> {
    const record = await this.userRepository.findWithRolesById(id, client);
    if (!record) {
      throw new HttpError(404, {
        title: 'User not found',
        detail: 'User no longer exists',
      });
    }

    return mapUser(record)!;
  }

  async listUsers(
    filter: { userId?: number; limit?: number; cursor?: number } = {},
    client?: TransactionClient,
  ): Promise<UserProfile[]> {
    if (filter.userId !== undefined) {
      const record = await this.userRepository.findWithRolesById(filter.userId, client);
      return record ? [mapUser(record)!] : [];
    }

    const take = Math.min(filter.limit ?? 20, 100);
    const records = await this.userRepository.listWithRoles(
      {
        take,
        cursor: filter.cursor,
      },
      client,
    );
    return records.map(record => mapUser(record)!);
  }

  async updateUser(
    userId: number,
    input: UpdateUserInput,
    client?: TransactionClient,
  ): Promise<UserProfile> {
    const db = this.getClient(client);
    const existing = await this.userRepository.findWithRolesById(userId, db);

    if (!existing) {
      throw new HttpError(404, {
        title: 'User not found',
        detail: 'User does not exist',
      });
    }

    if (
      input.email === undefined &&
      input.nickname === undefined &&
      input.phone === undefined &&
      input.merchantId === undefined
    ) {
      throw new HttpError(400, {
        title: 'Invalid request',
        detail: 'At least one field must be provided',
      });
    }

    if (input.merchantId !== undefined && input.merchantId !== null) {
      const hasCourierRole = existing.roles.some(entry => entry.role.name === RoleName.COURIER);
      if (hasCourierRole) {
        throw new HttpError(409, {
          title: 'Courier must be universal',
          detail: 'Courier users cannot be associated with a merchant',
        });
      }

      const merchant = await this.merchantRepository.findById(input.merchantId, db);
      if (!merchant) {
        throw new HttpError(404, {
          title: 'Merchant not found',
          detail: 'Merchant does not exist',
        });
      }
    }

    try {
      if (input.email !== undefined || input.nickname !== undefined || input.phone !== undefined) {
        await this.userRepository.updateUser(
          userId,
          {
            email: input.email,
            nickname: input.nickname,
            phone: input.phone,
          },
          db,
        );
      }

      if (input.merchantId === null) {
        await this.merchantRepository.removeMemberForUser(userId, db);
      } else if (input.merchantId !== undefined) {
        await this.merchantRepository.setMemberMerchant(
          input.merchantId,
          userId,
          MerchantRole.OWNER,
          db,
        );
      }
    } catch (error) {
      if (error instanceof PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new HttpError(409, {
          title: 'Email already registered',
          detail: 'An account with this email already exists',
        });
      }

      this.logger.error({ error }, 'Failed to update user');
      throw error;
    }

    const updated = await this.userRepository.findWithRolesById(userId, db);
    if (!updated) {
      throw new HttpError(500, {
        title: 'User update failed',
        detail: 'Unable to retrieve updated user',
      });
    }

    return mapUser(updated)!;
  }

  async deactivateUser(userId: number, client?: TransactionClient): Promise<boolean> {
    const db = this.getClient(client);
    const existing = await this.userRepository.findById(userId, db);

    if (!existing) {
      throw new HttpError(404, {
        title: 'User not found',
        detail: 'User does not exist',
      });
    }

    if (!existing.isActive) {
      return false;
    }

    await this.userRepository.deactivateUser(userId, db);
    return true;
  }

  async activateUser(userId: number, client?: TransactionClient): Promise<boolean> {
    const db = this.getClient(client);
    const existing = await this.userRepository.findById(userId, db);

    if (!existing) {
      throw new HttpError(404, {
        title: 'User not found',
        detail: 'User does not exist',
      });
    }

    if (existing.isActive) {
      return false;
    }

    if (existing.deletedAt) {
      throw new HttpError(409, {
        title: 'Account deleted',
        detail: 'Deleted accounts cannot be reactivated',
      });
    }

    await this.userRepository.activateUser(userId, db);
    return true;
  }

  async updatePassword(
    userId: number,
    newPassword: string,
    client?: TransactionClient,
  ): Promise<void> {
    const db = this.getClient(client);
    const existing = await this.userRepository.findById(userId, db);

    if (!existing) {
      throw new HttpError(404, {
        title: 'User not found',
        detail: 'User does not exist',
      });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    await this.userRepository.updatePassword(userId, passwordHash, db);
  }
}

export const mapUserProfile = mapUser;
