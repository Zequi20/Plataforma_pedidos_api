import { describe, expect, it, vi } from 'vitest';

import {
  selectLeastLoadedCourier,
  type CourierAssignmentCandidate,
} from '../../src/modules/orders/courier-assignment';

const couriers: CourierAssignmentCandidate[] = [
  { id: 501, userId: 401 },
  { id: 502, userId: 402 },
  { id: 503, userId: 403 },
];

describe('selectLeastLoadedCourier', () => {
  it('returns null when no couriers are available', () => {
    expect(selectLeastLoadedCourier([], new Map())).toBeNull();
  });

  it('selects the only courier with the fewest active assignments', () => {
    const selected = selectLeastLoadedCourier(
      couriers,
      new Map([
        [501, 3],
        [502, 1],
        [503, 2],
      ]),
    );

    expect(selected?.id).toBe(502);
  });

  it('uses a random index when every courier has the same assignment count', () => {
    const randomIndex = vi.fn().mockReturnValue(2);
    const selected = selectLeastLoadedCourier(
      couriers,
      new Map([
        [501, 0],
        [502, 0],
        [503, 0],
      ]),
      randomIndex,
    );

    expect(randomIndex).toHaveBeenCalledWith(3);
    expect(selected?.id).toBe(503);
  });

  it('randomizes among all couriers tied for the minimum load', () => {
    const randomIndex = vi.fn().mockReturnValue(1);
    const selected = selectLeastLoadedCourier(
      couriers,
      new Map([
        [501, 1],
        [502, 1],
        [503, 4],
      ]),
      randomIndex,
    );

    expect(randomIndex).toHaveBeenCalledWith(2);
    expect(selected?.id).toBe(502);
  });

  it('prioritizes merchant favorites over less-loaded global couriers', () => {
    const selected = selectLeastLoadedCourier(
      [
        { ...couriers[0], isFavorite: true },
        couriers[1],
        couriers[2],
      ],
      new Map([
        [501, 3],
        [502, 0],
        [503, 0],
      ]),
    );

    expect(selected?.id).toBe(501);
  });

  it('balances load among the favorite couriers', () => {
    const selected = selectLeastLoadedCourier(
      [
        { ...couriers[0], isFavorite: true },
        { ...couriers[1], isFavorite: true },
        couriers[2],
      ],
      new Map([
        [501, 2],
        [502, 1],
        [503, 0],
      ]),
    );

    expect(selected?.id).toBe(502);
  });
});
