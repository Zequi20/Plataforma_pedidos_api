import { describe, expect, it } from 'vitest';

import {
  calculateStraightLineDistanceKm,
  estimateCustomDeliveryCost,
  quoteCustomDelivery,
} from '../../src/modules/orders/custom-delivery-pricing';

describe('custom delivery pricing', () => {
  it('uses the configured base cost for the same origin and destination', () => {
    const point = { latitude: -25.2867, longitude: -57.647 };

    expect(calculateStraightLineDistanceKm(point, point)).toBe(0);
    expect(estimateCustomDeliveryCost(point, point)).toBe(5000);
  });

  it('increases the estimate as the straight-line distance grows', () => {
    const origin = { latitude: -25.2867, longitude: -57.647 };
    const destination = { latitude: -25.31, longitude: -57.58 };

    expect(calculateStraightLineDistanceKm(origin, destination)).toBeGreaterThan(0);
    expect(estimateCustomDeliveryCost(origin, destination)).toBeGreaterThan(5000);
  });
});

describe('custom delivery quote', () => {
  it('matches the cost charged when the order is created', () => {
    const origin = { latitude: -25.2867, longitude: -57.647 };
    const destination = { latitude: -25.31, longitude: -57.58 };

    const quote = quoteCustomDelivery(origin, destination);

    expect(quote.estimatedDeliveryCost).toBe(estimateCustomDeliveryCost(origin, destination));
    expect(quote.distanceKm).toBeCloseTo(calculateStraightLineDistanceKm(origin, destination), 1);
  });
});
