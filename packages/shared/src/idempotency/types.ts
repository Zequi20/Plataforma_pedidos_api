export const IDEMPOTENCY_HEADER = 'idempotency-key';
export const IDEMPOTENCY_TTL_SECONDS = 60 * 60 * 24;

export interface StoredIdempotentResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  createdAt: string;
  isBase64Encoded?: boolean;
  requestHash?: string;
  expiresAt?: string;
}

export interface IdempotencyStore {
  get(key: string): Promise<StoredIdempotentResponse | null>;
  set(
    key: string,
    value: StoredIdempotentResponse,
    ttlSeconds: number,
    lockToken?: string,
  ): Promise<void>;
  acquireLock(key: string, ttlSeconds: number, token: string): Promise<boolean>;
  releaseLock(key: string, token: string): Promise<void>;
}

export interface IdempotencyContext {
  lockToken: string;
  key: string;
  requestHash: string;
}
