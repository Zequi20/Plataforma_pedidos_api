import { Prisma } from '#prisma/client';
import type { PrismaClient, Role } from '#prisma/client';
import type { Logger } from 'pino';

import { AUTH_EVENT_TYPES, createOutboxEvent, HttpError } from '@apipedidos/shared';

import { mapUserProfile, type UserProfile } from '../users/user-service';
import { UserRepository, type TransactionClient } from '../users/user-repository';
import { RoleRepository } from './role-repository';
import { CourierRepository } from '../couriers/courier-repository';
import type { RoleName } from '@apipedidos/shared';


interface RoleChangeResult {
  user: UserProfile;
  changed: boolean;
}

export class RoleService {
  private readonly userRepository: UserRepository;
  private readonly roleRepository: RoleRepository;
  private readonly courierRepository: CourierRepository;

  constructor(private readonly prisma: PrismaClient, private readonly logger: Logger) {
    this.userRepository = new UserRepository(prisma);
    this.roleRepository = new RoleRepository(prisma);
    this.courierRepository = new CourierRepository(prisma);
  }

  private getClient(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  async listRoles(): Promise<Role[]> {
    return this.roleRepository.list();
  }

  async assignRole(userId: number, roleName: RoleName, actorId?: number): Promise<RoleChangeResult> {
    return this.prisma.$transaction(async tx => {
      const userRecord = await this.userRepository.findWithRolesById(userId, tx);

      if (!userRecord) {
        throw new HttpError(404, {
          title: 'User not found',
          detail: 'Target user does not exist'
        });
      }

      const role = await this.roleRepository.ensureByName(roleName, tx);
      const alreadyHasRole = userRecord.roles.some(entry => entry.roleId === role.id);
      const needsCourierProfile = roleName === 'COURIER' && !userRecord.courierProfile;

      if (roleName === 'COURIER' && userRecord.merchantMemberships.length > 0) {
        throw new HttpError(409, {
          title: 'Courier must be universal',
          detail: 'Remove the user merchant membership before assigning the courier role'
        });
      }

      if (!alreadyHasRole) {
        await this.userRepository.addRole(userId, role.id, actorId, tx);
      }

      if (needsCourierProfile) {
        await this.courierRepository.ensureForUser(userId, tx);
      }

      const updatedRecord = alreadyHasRole && !needsCourierProfile
        ? userRecord
        : await this.userRepository.findWithRolesById(userId, tx);

      const profile = mapUserProfile(updatedRecord);
      if (!profile) {
        throw new HttpError(500, {
          title: 'Failed to map user',
          detail: 'Unable to project user roles'
        });
      }

      if (!alreadyHasRole) {
        const event = createOutboxEvent(AUTH_EVENT_TYPES.USER_ROLE_CHANGED, String(userId), {
          userId,
          roles: profile.roles,
          changedBy: actorId ?? null,
          action: 'assigned',
          role: roleName
        });

        await tx.outboxEvent.create({
          data: {
            aggregateId: event.aggregateId,
            type: event.type,
            payload: event.payload,
            status: event.status,
            createdAt: event.createdAt,
            processedAt: event.processedAt,
            retries: event.retries,
            error: null
          }
        });
      }

      return {
        user: profile,
        changed: !alreadyHasRole
      } satisfies RoleChangeResult;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });
  }

  async removeRole(userId: number, roleName: RoleName, actorId?: number): Promise<RoleChangeResult> {
    return this.prisma.$transaction(async tx => {
      const userRecord = await this.userRepository.findWithRolesById(userId, tx);

      if (!userRecord) {
        throw new HttpError(404, {
          title: 'User not found',
          detail: 'Target user does not exist'
        });
      }

      const role = await this.roleRepository.findByName(roleName, tx);
      if (!role) {
        throw new HttpError(404, {
          title: 'Role not found',
          detail: 'Role does not exist'
        });
      }

      const hasRole = userRecord.roles.some(entry => entry.roleId === role.id);

      if (!hasRole) {
        return {
          user: mapUserProfile(userRecord)!,
          changed: false
        } satisfies RoleChangeResult;
      }

      if (userRecord.roles.length <= 1) {
        throw new HttpError(400, {
          title: 'Cannot remove last role',
          detail: 'User must have at least one role assigned'
        });
      }

      await this.userRepository.removeRole(userId, role.id, tx);
      const updatedRecord = await this.userRepository.findWithRolesById(userId, tx);
      const profile = mapUserProfile(updatedRecord);

      if (!profile) {
        throw new HttpError(500, {
          title: 'Failed to map user',
          detail: 'Unable to project user roles'
        });
      }

      const event = createOutboxEvent(AUTH_EVENT_TYPES.USER_ROLE_CHANGED, String(userId), {
        userId,
        roles: profile.roles,
        changedBy: actorId ?? null,
        action: 'removed',
        role: roleName
      });

      await tx.outboxEvent.create({
        data: {
          aggregateId: event.aggregateId,
          type: event.type,
          payload: event.payload,
          status: event.status,
          createdAt: event.createdAt,
          processedAt: event.processedAt,
          retries: event.retries,
          error: null
        }
      });

      return {
        user: profile,
        changed: true
      } satisfies RoleChangeResult;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });
  }
}
