import { describe, expect, it } from 'vitest';

import { planRoutes, type StopAssignment } from '../../src/modules/logistics/import-service';
import {
  calculateSettlement,
  mergeSettlements,
  type SettlementShipmentInput,
} from '../../src/modules/logistics/settlement';

const groups = ['a', 'b', 'c', 'd'].map(addressKey => ({ addressKey }));
const courier = (courierId: number, stopKeys: string[] | null): StopAssignment => ({
  courierId,
  courierUserId: courierId + 100,
  stopKeys,
});

const invalid = (assignments: StopAssignment[]): Record<string, unknown> => {
  try {
    planRoutes(groups, assignments);
  } catch (error) {
    return error as Record<string, unknown>;
  }
  throw new Error('expected the plan to be rejected');
};

describe('split a sheet among couriers', () => {
  it('gives every stop to a single courier when no stops are named', () => {
    const plan = planRoutes(groups, [courier(1, null)]);
    expect(plan).toHaveLength(1);
    expect(plan[0].groups.map(group => group.addressKey)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps the sheet order inside each courier part', () => {
    const plan = planRoutes(groups, [courier(1, ['d', 'a']), courier(2, ['c', 'b'])]);
    expect(plan.map(item => item.groups.map(group => group.addressKey))).toEqual([
      ['a', 'd'],
      ['b', 'c'],
    ]);
  });

  it('rejects stops left without a courier', () => {
    const error = invalid([courier(1, ['a', 'b']), courier(2, ['c'])]);
    expect(error).toMatchObject({ status: 409, extensions: { code: 'ASSIGNMENT_INVALID' } });
    expect(error.message).toBe('Queda 1 parada sin repartidor. Asignala antes de crear los recorridos.');
    expect(JSON.stringify(error)).toContain('"unassignedStops":["d"]');
  });

  it('rejects a stop given twice, an unknown stop and a courier without stops', () => {
    expect(JSON.stringify(invalid([courier(1, ['a', 'b', 'c', 'd']), courier(2, ['a'])]))).toContain(
      '"duplicatedStops":["a"]',
    );
    expect(JSON.stringify(invalid([courier(1, ['a', 'b', 'c', 'd', 'z'])]))).toContain('"unknownStops":["z"]');
    expect(JSON.stringify(invalid([courier(1, ['a', 'b', 'c', 'd']), courier(2, ['x'])]))).toContain(
      '"emptyCouriers":[2]',
    );
  });

  it('does not let one courier take everything implicitly when there are several', () => {
    expect(invalid([courier(1, null), courier(2, ['a'])])).toMatchObject({
      extensions: { code: 'ASSIGNMENT_INVALID' },
    });
  });
});

describe('settlement of a split sheet', () => {
  const shipment = (
    id: number,
    status: 'DELIVERED' | 'FAILED' | 'MISSING',
    amount: number,
    collected: number,
    senderName = 'Dropi',
  ): SettlementShipmentInput => ({
    id,
    trackingNumber: String(700000 + id),
    senderName,
    remito: null,
    packages: 1,
    amountToCollect: amount,
    status,
    lastFailureReason: status === 'FAILED' ? 'RECIPIENT_ABSENT' : null,
    collections: collected > 0 ? [{ amount: collected, status: 'RECORDED' as const }] : [],
  });

  it('adds up every courier part as the carrier settles the whole sheet', () => {
    const first = calculateSettlement([shipment(1, 'DELIVERED', 100_000, 100_000), shipment(2, 'FAILED', 50_000, 0)], 'PYG');
    const second = calculateSettlement(
      [shipment(3, 'DELIVERED', 80_000, 60_000, 'TAVIM'), shipment(4, 'MISSING', 30_000, 0), shipment(5, 'DELIVERED', 20_000, 20_000)],
      'PYG',
    );
    const merged = mergeSettlements([first, second], 'PYG');
    expect(merged).toMatchObject({
      expectedAmount: 200_000,
      collectedAmount: 180_000,
      differenceAmount: -20_000,
      counts: { shipments: 5, delivered: 3, returnPending: 1, missing: 1, deliveredWithCollectionDifference: 1 },
      packages: { total: 5, delivered: 3, returnPending: 1, missing: 1 },
    });
    expect(merged.bySender).toEqual([
      expect.objectContaining({ senderName: 'Dropi', delivered: 2, returnPending: 1, missing: 1, expectedAmount: 120_000, collectedAmount: 120_000 }),
      expect.objectContaining({ senderName: 'TAVIM', delivered: 1, expectedAmount: 80_000, collectedAmount: 60_000 }),
    ]);
    expect(merged.delivered.map(line => line.shipmentId)).toEqual([1, 3, 5]);
    expect(merged.toReturn.map(line => line.shipmentId)).toEqual([2]);
    expect(merged.missing.map(line => line.shipmentId)).toEqual([4]);
  });

  it('is the same as the single settlement for one route', () => {
    const only = calculateSettlement([shipment(1, 'DELIVERED', 100_000, 90_000)], 'PYG');
    expect(mergeSettlements([only], 'PYG')).toEqual(only);
  });
});
