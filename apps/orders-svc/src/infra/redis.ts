import Redis from 'ioredis';

import { env } from '../env';

let client: Redis | undefined;

export const getRedisClient = (): Redis => {
  if (!client) {
    client = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: 3,
      enableAutoPipelining: true
    });
  }

  return client;
};
