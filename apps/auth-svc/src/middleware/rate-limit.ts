import type { NextFunction, Request, Response } from 'express';
import type { Redis } from 'ioredis';

import { HttpError } from '@apipedidos/shared';

interface RateLimitOptions {
  keyPrefix: string;
  limit: number;
  windowMs: number;
}

const WINDOW_BUFFER_MS = 1000;

type RateLimiter = (req: Request, res: Response, next: NextFunction) => Promise<void>;

export const createRateLimiter = (redis: Redis, options: RateLimitOptions): RateLimiter => {
  const windowMs = options.windowMs;
  const limit = options.limit;
  const prefix = options.keyPrefix;

  return async (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip ?? 'unknown';
    const key = `${prefix}:${ip}`;
    const now = Date.now();
    const windowStart = now - windowMs;

    try {
      const pipeline = redis.multi();
      pipeline.zadd(key, now, now.toString());
      pipeline.zremrangebyscore(key, 0, windowStart);
      pipeline.zcard(key);
      pipeline.pexpire(key, windowMs + WINDOW_BUFFER_MS);
      const results = await pipeline.exec();
      const countResult = results?.[2]?.[1];
      const requestCount = typeof countResult === 'number' ? countResult : parseInt(String(countResult ?? '0'), 10);

      res.setHeader('x-ratelimit-limit', limit.toString());
      res.setHeader('x-ratelimit-remaining', Math.max(limit - requestCount, 0).toString());

      if (requestCount <= limit) {
        return next();
      }

      const earliest = await redis.zrange(key, 0, 0);
      let retryAfter = Math.ceil(windowMs / 1000);

      if (earliest.length > 0) {
        const oldest = Number(earliest[0]);
        const delta = windowMs - (now - oldest);
        retryAfter = Math.max(Math.ceil(delta / 1000), 1);
      }

      res.setHeader('retry-after', retryAfter.toString());

      throw new HttpError(429, {
        title: 'Too Many Requests',
        detail: 'Rate limit exceeded. Please try again later.'
      });
    } catch (error) {
      if (error instanceof HttpError) {
        throw error;
      }

      next(error);
    }
  };
};
