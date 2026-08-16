import { Prisma, RoleName } from '#prisma/client';
import type { PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';

import { AUTH_EVENT_TYPES, createOutboxEvent, HttpError } from '@apipedidos/shared';

import { RoleRepository } from '../roles/role-repository';
import { UserRepository } from '../users/user-repository';
import { mapUserProfile, type EntityReference } from '../users/user-service';
import { CourierRepository, type CourierWithUser } from './courier-repository';

export interface CourierProfile {
  id: number;
  name: string | null;
  user: EntityReference;
  isActive: boolean;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateCourierInput {
  userId: number;
  name?: string | null;
  metadata?: Prisma.InputJsonValue | null;
}

export interface UpdateCourierInput {
  name?: string | null;
  metadata?: Prisma.InputJsonValue | null;
}

export interface ListCouriersFilters {
  limit?: number;
  cursor?: number;
  merchantId?: number;
}

export class CourierService {
  private readonly courierRepository: CourierRepository;
  private readonly roleRepository: RoleRepository;
  private readonly userRepository: UserRepository;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
  ) {
    this.courierRepository = new CourierRepository(prisma);
    this.roleRepository = new RoleRepository(prisma);
    this.userRepository = new UserRepository(prisma);
  }

  private mapCourier(record: CourierWithUser): CourierProfile {
    return {
      id: record.id,
      name: record.name ?? null,
      user: {
        id: record.userId,
        email: record.user.email,
        phone: record.user.phone ?? undefined,
      },
      isActive: record.user.isActive,
      metadata: record.metadata ?? null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    } satisfies CourierProfile;
  }

  async createCourier(
    input: CreateCourierInput,
    actorId?: number,
    merchantId?: number,
  ): Promise<{ courier: CourierProfile; created: boolean }> {
    return this.prisma.$transaction(
      async tx => {
        const userRecord = await this.userRepository.findWithRolesById(input.userId, tx);

        if (!userRecord) {
          throw new HttpError(404, {
            title: 'User not found',
            detail: 'Target user does not exist',
          });
        }

        if (
          merchantId !== undefined &&
          !userRecord.merchantMemberships.some(member => member.merchantId === merchantId)
        ) {
          throw new HttpError(403, {
            title: 'Forbidden',
            detail: 'Merchant users can only manage couriers from their own merchant',
          });
        }

        const role = await this.roleRepository.ensureByName(RoleName.COURIER, tx);
        const alreadyHasRole = userRecord.roles.some(entry => entry.roleId === role.id);

        if (!alreadyHasRole) {
          await this.userRepository.addRole(input.userId, role.id, actorId, tx);
        }

        const existingCourier = await this.courierRepository.findByUserId(input.userId, tx);
        let courierRecord = existingCourier;
        let created = false;

        if (!courierRecord) {
          courierRecord = await this.courierRepository.createForUser(
            input.userId,
            input.metadata ?? null,
            input.name ?? null,
            tx,
          );
          created = true;
        } else if (input.metadata !== undefined || input.name !== undefined) {
          courierRecord = await this.courierRepository.updateProfile(
            courierRecord.id,
            {
              metadata: input.metadata,
              name: input.name,
            },
            tx,
          );
        }

        if (!alreadyHasRole) {
          const updatedRecord = await this.userRepository.findWithRolesById(input.userId, tx);
          const profile = mapUserProfile(updatedRecord);

          if (!profile) {
            throw new HttpError(500, {
              title: 'Failed to map user',
              detail: 'Unable to project user roles',
            });
          }

          const event = createOutboxEvent(
            AUTH_EVENT_TYPES.USER_ROLE_CHANGED,
            String(input.userId),
            {
              userId: input.userId,
              roles: profile.roles,
              changedBy: actorId ?? null,
              action: 'assigned',
              role: RoleName.COURIER,
            },
          );

          await tx.outboxEvent.create({
            data: {
              aggregateId: event.aggregateId,
              type: event.type,
              payload: event.payload,
              status: event.status,
              createdAt: event.createdAt,
              processedAt: event.processedAt,
              retries: event.retries,
              error: null,
            },
          });
        }

        if (!courierRecord) {
          this.logger.error({ userId: input.userId }, 'Failed to create courier profile');
          throw new HttpError(500, {
            title: 'Courier creation failed',
            detail: 'Unable to create courier profile',
          });
        }

        return {
          courier: this.mapCourier(courierRecord),
          created,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );
  }

  async updateCourier(
    id: number,
    input: UpdateCourierInput,
    merchantId?: number,
  ): Promise<CourierProfile> {
    const existing = await this.courierRepository.findById(id, undefined, merchantId);

    if (!existing) {
      throw new HttpError(404, {
        title: 'Courier not found',
        detail: 'Courier does not exist',
      });
    }

    if (input.metadata === undefined && input.name === undefined) {
      throw new HttpError(400, {
        title: 'Invalid request',
        detail: 'At least one field must be provided',
      });
    }

    const updated = await this.courierRepository.updateProfile(id, {
      metadata: input.metadata,
      name: input.name,
    });
    return this.mapCourier(updated);
  }

  async getCourierById(id: number, merchantId?: number): Promise<CourierProfile | null> {
    const record = await this.courierRepository.findById(id, undefined, merchantId);
    return record ? this.mapCourier(record) : null;
  }

  async listCouriers(filters: ListCouriersFilters): Promise<CourierProfile[]> {
    const take = Math.min(filters.limit ?? 20, 100);
    const records = await this.courierRepository.list({
      take,
      cursor: filters.cursor,
      merchantId: filters.merchantId,
    });
    return records.map(record => this.mapCourier(record));
  }

  async deleteCourier(id: number, actorId?: number, merchantId?: number): Promise<void> {
    await this.prisma.$transaction(
      async tx => {
        const courier = await this.courierRepository.findById(id, tx, merchantId);

        if (!courier) {
          throw new HttpError(404, {
            title: 'Courier not found',
            detail: 'Courier does not exist',
          });
        }

        const userRecord = await this.userRepository.findWithRolesById(courier.userId, tx);

        if (!userRecord) {
          throw new HttpError(404, {
            title: 'User not found',
            detail: 'Courier user does not exist',
          });
        }

        const role = await this.roleRepository.findByName(RoleName.COURIER, tx);
        if (!role) {
          throw new HttpError(404, {
            title: 'Role not found',
            detail: 'Courier role does not exist',
          });
        }

        const hasRole = userRecord.roles.some(entry => entry.roleId === role.id);

        if (hasRole) {
          if (userRecord.roles.length <= 1) {
            const fallbackRole = await this.roleRepository.ensureByName(RoleName.CUSTOMER, tx);
            await this.userRepository.addRole(userRecord.id, fallbackRole.id, actorId, tx);
          }

          await this.userRepository.removeRole(userRecord.id, role.id, tx);
          const updatedRecord = await this.userRepository.findWithRolesById(userRecord.id, tx);
          const profile = mapUserProfile(updatedRecord);

          if (!profile) {
            throw new HttpError(500, {
              title: 'Failed to map user',
              detail: 'Unable to project user roles',
            });
          }

          const event = createOutboxEvent(
            AUTH_EVENT_TYPES.USER_ROLE_CHANGED,
            String(userRecord.id),
            {
              userId: userRecord.id,
              roles: profile.roles,
              changedBy: actorId ?? null,
              action: 'removed',
              role: RoleName.COURIER,
            },
          );

          await tx.outboxEvent.create({
            data: {
              aggregateId: event.aggregateId,
              type: event.type,
              payload: event.payload,
              status: event.status,
              createdAt: event.createdAt,
              processedAt: event.processedAt,
              retries: event.retries,
              error: null,
            },
          });
        }

        await this.courierRepository.deleteById(id, tx);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );
  }
}
