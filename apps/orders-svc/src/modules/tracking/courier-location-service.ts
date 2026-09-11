import type { OrderStatus, PrismaClient } from '#prisma/client';
import {
  HttpError,
  ORDER_STATUS_COURIER_TRACKING_VALUES,
  type AuthenticatedUser,
} from '@apipedidos/shared';
import type { Redis } from 'ioredis';

import { env } from '../../env';
import type { CourierLocationRealtimePayload, OrdersGateway } from '../../ws/orders-gateway';

const ACTIVE_TRACKING_STATUSES = ORDER_STATUS_COURIER_TRACKING_VALUES as readonly OrderStatus[];
const MAX_LOCATION_AGE_MS = 5 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 60 * 1000;

const UPDATE_LOCATION_SCRIPT = `
local current = redis.call('HGET', KEYS[1], 'capturedAtEpochMs')
if current and tonumber(current) >= tonumber(ARGV[2]) then
  return 0
end
redis.call('HSET', KEYS[1], 'payload', ARGV[1], 'capturedAtEpochMs', ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[3])
return 1
`;

interface CourierLocationInput {
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  heading?: number;
  speedMetersPerSecond?: number;
  capturedAt: Date;
}

export interface CourierLocationUpdateResult {
  data: CourierLocationRealtimePayload;
  accepted: boolean;
}

export interface CourierLocationReadResult {
  data: CourierLocationRealtimePayload | null;
}

export class CourierLocationService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly redis: Redis,
    private readonly gateway: OrdersGateway,
  ) {}

  async updateLocation(
    orderId: number,
    actor: AuthenticatedUser,
    input: CourierLocationInput,
  ): Promise<CourierLocationUpdateResult> {
    if (!actor.roles.includes('COURIER') || !actor.courierId) {
      throw new HttpError(403, {
        title: 'Forbidden',
        detail: 'Only the assigned courier can update location',
      });
    }

    const order = await this.findOrderOrThrow(orderId);
    if (order.courierId !== actor.courierId) {
      throw new HttpError(403, {
        title: 'Forbidden',
        detail: 'Courier is not assigned to this order',
      });
    }

    if (!ACTIVE_TRACKING_STATUSES.includes(order.status)) {
      throw new HttpError(409, {
        title: 'Tracking unavailable',
        detail: 'Courier location can only be updated while the delivery is active',
      });
    }

    this.assertTimestampIsReasonable(input.capturedAt);
    const data: CourierLocationRealtimePayload = {
      orderId: String(orderId),
      courierId: actor.courierId,
      latitude: input.latitude,
      longitude: input.longitude,
      accuracyMeters: input.accuracyMeters,
      heading: input.heading,
      speedMetersPerSecond: input.speedMetersPerSecond,
      capturedAt: input.capturedAt.toISOString(),
      receivedAt: new Date().toISOString(),
    };

    const accepted =
      Number(
        await this.redis.eval(
          UPDATE_LOCATION_SCRIPT,
          1,
          this.locationKey(orderId),
          JSON.stringify(data),
          String(input.capturedAt.getTime()),
          String(env.COURIER_LOCATION_TTL_SECONDS),
        ),
      ) === 1;

    if (accepted) {
      this.gateway.emitCourierLocationToOrder(String(orderId), data);
      return { data, accepted: true };
    }

    return {
      data: (await this.readLocation(orderId)) ?? data,
      accepted: false,
    };
  }

  async getLocation(orderId: number, actor: AuthenticatedUser): Promise<CourierLocationReadResult> {
    const order = await this.findOrderOrThrow(orderId);
    const canRead =
      actor.roles.includes('ADMIN') ||
      actor.id === order.customerId ||
      (actor.merchantId !== undefined && actor.merchantId === order.merchantId) ||
      (actor.courierId !== undefined && actor.courierId === order.courierId);

    if (!canRead) {
      throw new HttpError(403, {
        title: 'Forbidden',
        detail: 'Order location is not accessible with current role',
      });
    }

    return { data: await this.readLocation(orderId) };
  }

  async clearLocation(orderId: number): Promise<void> {
    await this.redis.del(this.locationKey(orderId));
  }

  private async findOrderOrThrow(orderId: number): Promise<{
    customerId: number;
    merchantId: number | null;
    courierId: number | null;
    status: OrderStatus;
  }> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        customerId: true,
        merchantId: true,
        courierId: true,
        status: true,
      },
    });

    if (!order) {
      throw new HttpError(404, {
        title: 'Order not found',
        detail: 'Order does not exist',
      });
    }

    return order;
  }

  private async readLocation(orderId: number): Promise<CourierLocationRealtimePayload | null> {
    const payload = await this.redis.hget(this.locationKey(orderId), 'payload');
    if (!payload) return null;

    try {
      return JSON.parse(payload) as CourierLocationRealtimePayload;
    } catch {
      await this.clearLocation(orderId);
      return null;
    }
  }

  private assertTimestampIsReasonable(capturedAt: Date): void {
    const ageMs = Date.now() - capturedAt.getTime();
    if (ageMs > MAX_LOCATION_AGE_MS || ageMs < -MAX_FUTURE_SKEW_MS) {
      throw new HttpError(400, {
        title: 'Invalid location timestamp',
        detail: 'capturedAt is too old or too far in the future',
      });
    }
  }

  private locationKey(orderId: number): string {
    return `${env.SERVICE_NAME}:tracking:order:${String(orderId)}`;
  }
}
