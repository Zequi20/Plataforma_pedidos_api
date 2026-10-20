import { HttpError } from '@apipedidos/shared';

/**
 * Position in an order list sorted by `createdAt DESC, id DESC`. Both values are immutable, so
 * new orders or status changes never move the rows a client has not read yet.
 */
export interface OrderListPosition {
  createdAt: Date;
  id: number;
}

const PREFIX = 'v1.';

export const encodeOrderListCursor = (position: OrderListPosition): string =>
  PREFIX +
  Buffer.from(JSON.stringify([position.createdAt.toISOString(), position.id])).toString(
    'base64url',
  );

const invalidCursor = (): HttpError =>
  new HttpError(400, {
    title: 'Invalid cursor',
    detail: 'The cursor is not valid for this list; start again without a cursor',
    extensions: { code: 'INVALID_CURSOR' },
  });

/**
 * Accepts an opaque `nextCursor` or, for older clients, the numeric id of the last order seen.
 */
export const decodeOrderListCursor = (value: string): OrderListPosition | { legacyId: number } => {
  if (/^\d+$/.test(value)) {
    const legacyId = Number(value);
    if (Number.isSafeInteger(legacyId) && legacyId > 0) return { legacyId };
    throw invalidCursor();
  }
  if (!value.startsWith(PREFIX)) throw invalidCursor();

  try {
    const parsed = JSON.parse(
      Buffer.from(value.slice(PREFIX.length), 'base64url').toString('utf8'),
    ) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== 2) throw invalidCursor();
    const [createdAt, id] = parsed as [unknown, unknown];
    const date = typeof createdAt === 'string' ? new Date(createdAt) : new Date(Number.NaN);
    if (
      Number.isNaN(date.getTime()) ||
      typeof id !== 'number' ||
      !Number.isSafeInteger(id) ||
      id <= 0
    ) {
      throw invalidCursor();
    }
    return { createdAt: date, id };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw invalidCursor();
  }
};
