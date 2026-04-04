declare module 'ioredis-mock' {
  import type { Redis as IORedisClient } from 'ioredis';

  const RedisMock: {
    new (...args: unknown[]): IORedisClient;
  };

  export default RedisMock;
}
