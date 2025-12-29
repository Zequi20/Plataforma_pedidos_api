import { Prisma, RoleName } from '#prisma/client';
import type { PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';

import { AUTH_EVENT_TYPES, createOutboxEvent, HttpError } from '@apipedidos/shared';

import { RoleRepository } from '../roles/role-repository';
import { UserRepository } from '../users/user-repository';
import { mapUserProfile } from '../users/user-service';
import { CourierRepository } from './courier-repository';

export interface CourierProfile {
  id: number;
  userId: number;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateCourierInput {
  userId: number;
  metadata?: Prisma.InputJsonValue | null;
}

export interface UpdateCourierInput {
  metadata: Prisma.InputJsonValue | null;
}

export class CourierService {
  private readonly courierRepository: CourierRepository;
  private readonly roleRepository: RoleRepository;
  private readonly userRepository: UserRepository;

  constructor(private readonly prisma: PrismaClient, private readonly logger: Logger) {
    this.courierRepository = new CourierRepository(prisma);
    this.roleRepository = new RoleRepository(prisma);
    this.userRepository = new UserRepository(prisma);
  }

  private mapCourier(record: Prisma.CourierGetPayload<{}>): CourierProfile {
    return {
      id: record.id,
      userId: record.userId,
      metadata: record.metadata ?? null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    } satisfies CourierProfile;
  }

  async createCourier(
    input: CreateCourierInput,
    actorId?: number
  ): Promise<{ courier: CourierProfile; created: boolean }> {
    return this.prisma.$transaction(async tx => {
      const userRecord = await this.userRepository.findWithRolesById(input.userId, tx);

      if (!userRecord) {
        throw new HttpError(404, {
          title: 'User not found',
          detail: 'Target user does not exist'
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
          tx
        );
        created = true;
      } else if (input.metadata !== undefined) {
        courierRecord = await this.courierRepository.updateMetadata(
          courierRecord.id,
          input.metadata,
          tx
        );
      }

      if (!alreadyHasRole) {
        const updatedRecord = await this.userRepository.findWithRolesById(input.userId, tx);
        const profile = mapUserProfile(updatedRecord);

        if (!profile) {
          throw new HttpError(500, {
            title: 'Failed to map user',
            detail: 'Unable to project user roles'
          });
        }

        const event = createOutboxEvent(AUTH_EVENT_TYPES.USER_ROLE_CHANGED, String(input.userId), {
          userId: input.userId,
          roles: profile.roles,
          changedBy: actorId ?? null,
          action: 'assigned',
          role: RoleName.COURIER
        });

        await tx.outboxEvent.create({
          data: {
            id: event.id,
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

      if (!courierRecord) {
        this.logger.error({ userId: input.userId }, 'Failed to create courier profile');
        throw new HttpError(500, {
          title: 'Courier creation failed',
          detail: 'Unable to create courier profile'
        });
      }

      return {
        courier: this.mapCourier(courierRecord),
        created
      };
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });
  }

  async updateCourier(id: number, input: UpdateCourierInput): Promise<CourierProfile> {
    const existing = await this.courierRepository.findById(id);

    if (!existing) {
      throw new HttpError(404, {
        title: 'Courier not found',
        detail: 'Courier does not exist'
      });
    }

    const updated = await this.courierRepository.updateMetadata(id, input.metadata);
    return this.mapCourier(updated);
  }

  async getCourierById(id: number): Promise<CourierProfile | null> {
    const record = await this.courierRepository.findById(id);
    return record ? this.mapCourier(record) : null;
  }
}
