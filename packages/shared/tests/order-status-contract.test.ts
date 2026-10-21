import { describe, expect, it } from 'vitest';

import {
  ORDER_STATUS_CONTRACT,
  normalizeOrderStatus,
  orderStatusLabel,
} from '../src/order-status-contract';

describe('order status contract', () => {
  it('keeps the persisted workflow and fulfillment paths canonical', () => {
    expect(ORDER_STATUS_CONTRACT.canonicalStatuses).toEqual([
      'PLACED',
      'CONFIRMED',
      'ASSIGNED',
      'PICKED_UP',
      'DELIVERED',
      'CANCELED',
    ]);
    expect(ORDER_STATUS_CONTRACT.workflows.DELIVERY).toEqual([
      'PLACED',
      'CONFIRMED',
      'ASSIGNED',
      'PICKED_UP',
      'DELIVERED',
    ]);
    expect(ORDER_STATUS_CONTRACT.workflows.PICKUP).toEqual([
      'PLACED',
      'CONFIRMED',
      'DELIVERED',
    ]);
  });

  it('normalizes legacy aliases to persisted statuses', () => {
    expect(normalizeOrderStatus('created')).toBe('PLACED');
    expect(normalizeOrderStatus('in-transit')).toBe('PICKED_UP');
    expect(normalizeOrderStatus('cancelled')).toBe('CANCELED');
    expect(normalizeOrderStatus('not-a-status')).toBeUndefined();
  });

  it('provides audience and fulfillment-specific labels', () => {
    expect(orderStatusLabel('CONFIRMED', 'customer', 'DELIVERY')).toBe(
      'Buscando repartidor',
    );
    expect(orderStatusLabel('CONFIRMED', 'customer', 'PICKUP')).toBe('En preparación');
    expect(orderStatusLabel('PICKED_UP', 'merchant', 'DELIVERY')).toBe('En camino');
  });

  it('presents service orders with the pickup workflow but their own labels', () => {
    expect(ORDER_STATUS_CONTRACT.visualTimelines.customer.SERVICE).toEqual(
      ORDER_STATUS_CONTRACT.visualTimelines.customer.PICKUP,
    );
    expect(orderStatusLabel('CONFIRMED', 'customer', 'SERVICE')).toBe('Confirmado');
    expect(orderStatusLabel('DELIVERED', 'customer', 'SERVICE')).toBe('Realizado');
    expect(orderStatusLabel('DELIVERED', 'merchant', 'SERVICE')).toBe('Realizado');
  });
});
