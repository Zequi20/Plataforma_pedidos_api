import { describe, expect, it } from 'vitest';

import { OrderStatus } from '#prisma/client';
import {
  ORDER_STATUS_CONTRACT_VERSION,
  ORDER_STATUS_VALUES,
  normalizeOrderStatus,
} from '@apipedidos/shared';

describe('orders service status contract', () => {
  it('keeps Prisma values aligned with the shared contract', () => {
    expect(Object.values(OrderStatus)).toEqual([...ORDER_STATUS_VALUES]);
    expect(ORDER_STATUS_CONTRACT_VERSION).toBeGreaterThan(0);
  });

  it('accepts only canonical values after alias normalization', () => {
    expect(normalizeOrderStatus('in-transit')).toBe('PICKED_UP');
    expect(normalizeOrderStatus('CANCELLED')).toBe('CANCELED');
    expect(normalizeOrderStatus('UNKNOWN')).toBeUndefined();
  });
});
