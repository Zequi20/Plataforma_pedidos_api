import type { Redis } from 'ioredis';

export const DEFAULT_COURIER_PRESENCE_TTL_SECONDS = 90;

const PRESENCE_KEY_PREFIX = 'y4pido:courier-presence:';

const REGISTER_CONNECTION_SCRIPT = `
redis.call('SADD', KEYS[1], ARGV[1])
redis.call('EXPIRE', KEYS[1], ARGV[2])
return 1
`;

const REMOVE_CONNECTION_SCRIPT = `
redis.call('SREM', KEYS[1], ARGV[1])
local remaining = redis.call('SCARD', KEYS[1])
if remaining == 0 then
  redis.call('DEL', KEYS[1])
end
return remaining
`;

const presenceKey = (courierId: number): string => `${PRESENCE_KEY_PREFIX}${String(courierId)}`;

export class CourierPresenceStore {
  constructor(
    private readonly redis: Redis,
    private readonly ttlSeconds = DEFAULT_COURIER_PRESENCE_TTL_SECONDS,
  ) {}

  async registerConnection(courierId: number, connectionId: string): Promise<void> {
    await this.redis.eval(
      REGISTER_CONNECTION_SCRIPT,
      1,
      presenceKey(courierId),
      connectionId,
      String(this.ttlSeconds),
    );
  }

  async refreshConnection(courierId: number, connectionId: string): Promise<void> {
    await this.registerConnection(courierId, connectionId);
  }

  async removeConnection(courierId: number, connectionId: string): Promise<void> {
    await this.redis.eval(REMOVE_CONNECTION_SCRIPT, 1, presenceKey(courierId), connectionId);
  }

  async findOnlineCourierIds(courierIds: number[]): Promise<Set<number>> {
    const uniqueIds = Array.from(new Set(courierIds));
    if (uniqueIds.length === 0) {
      return new Set();
    }

    const connectionCounts = await Promise.all(
      uniqueIds.map(courierId => this.redis.scard(presenceKey(courierId))),
    );

    return new Set(uniqueIds.filter((_courierId, index) => (connectionCounts[index] ?? 0) > 0));
  }
}
