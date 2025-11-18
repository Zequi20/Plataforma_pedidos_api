export const IDEMPOTENCY_HEADER = 'idempotency-key';
export const IDEMPOTENCY_TTL_SECONDS = 60 * 60 * 24;

export interface StoredIdempotentResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  createdAt: string;
  isBase64Encoded?: boolean;
  requestHash?: string;
}

export interface IdempotencyStore {
  get(key: string): Promise<StoredIdempotentResponse | null>;
  set(key: string, value: StoredIdempotentResponse, ttlSeconds: number): Promise<void>;
  acquireLock(key: string, ttlSeconds: number): Promise<boolean>;
  releaseLock(key: string): Promise<void>;
}
