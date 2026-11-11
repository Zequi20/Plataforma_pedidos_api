import { describe, expect, it } from 'vitest';

import {
  calculateSettlement,
  closingStatusOf,
  collectionStatusFor,
  type SettlementShipmentInput,
} from '../../src/modules/logistics/settlement';

const shipment = (overrides: Partial<SettlementShipmentInput>): SettlementShipmentInput => ({
  id: 1,
  trackingNumber: '700001',
  senderName: 'Dropi',
  remito: null,
  packages: 1,
  amountToCollect: 180000,
  status: 'DELIVERED',
  lastFailureReason: null,
  collections: [{ amount: 180000, status: 'RECORDED' }],
  ...overrides,
});

describe('closingStatusOf', () => {
  it('sends back everything that was not delivered or missing', () => {
    expect(closingStatusOf('RECEIVED')).toBe('RETURN_PENDING');
    expect(closingStatusOf('FAILED')).toBe('RETURN_PENDING');
    expect(closingStatusOf('PENDING_RECEIPT')).toBe('RETURN_PENDING');
    expect(closingStatusOf('DELIVERED')).toBe('DELIVERED');
    expect(closingStatusOf('MISSING')).toBe('MISSING');
  });
});

describe('collectionStatusFor', () => {
  it.each([
    [0, 0, 'NOT_REQUIRED'],
    [180000, 0, 'PENDING'],
    [180000, 100000, 'PARTIAL'],
    [180000, 180000, 'COLLECTED'],
    [180000, 200000, 'COLLECTED'],
  ])('expected %d, recorded %d → %s', (expected, recorded, status) => {
    expect(collectionStatusFor(expected, recorded)).toBe(status);
  });
});

describe('calculateSettlement', () => {
  it('owes what was collected and compares it with what the delivered shipments expected', () => {
    const snapshot = calculateSettlement(
      [
        shipment({ id: 1 }),
        // Collected less than expected.
        shipment({
          id: 2,
          trackingNumber: '700002',
          amountToCollect: 219990,
          collections: [{ amount: 220000, status: 'VOIDED' }, { amount: 219950, status: 'RECORDED' }],
        }),
        // Delivered without collection.
        shipment({ id: 3, trackingNumber: '700003', collections: [] }),
        // Not delivered: goes back to the carrier.
        shipment({
          id: 4,
          trackingNumber: '700004',
          senderName: 'TAVIM',
          status: 'FAILED',
          packages: 2,
          lastFailureReason: 'RECIPIENT_ABSENT',
          collections: [],
        }),
        shipment({ id: 5, trackingNumber: '700005', status: 'MISSING', collections: [] }),
      ],
      'PYG',
    );

    expect(snapshot.expectedAmount).toBe(180000 + 219990 + 180000);
    expect(snapshot.collectedAmount).toBe(180000 + 219950);
    expect(snapshot.differenceAmount).toBe(219950 - 219990 - 180000);
    expect(snapshot.counts).toEqual({
      shipments: 5,
      delivered: 3,
      returnPending: 1,
      missing: 1,
      deliveredWithCollectionDifference: 2,
    });
    expect(snapshot.packages).toEqual({ total: 6, delivered: 3, returnPending: 2, missing: 1 });
    expect(snapshot.toReturn).toEqual([
      expect.objectContaining({ trackingNumber: '700004', reason: 'RECIPIENT_ABSENT', packages: 2 }),
    ]);
    expect(snapshot.missing).toEqual([expect.objectContaining({ trackingNumber: '700005' })]);
    expect(snapshot.bySender).toEqual([
      {
        senderName: 'Dropi',
        delivered: 3,
        returnPending: 0,
        missing: 1,
        expectedAmount: 579990,
        collectedAmount: 399950,
      },
      {
        senderName: 'TAVIM',
        delivered: 0,
        returnPending: 1,
        missing: 0,
        expectedAmount: 0,
        collectedAmount: 0,
      },
    ]);
  });

  it('never counts voided collections', () => {
    const snapshot = calculateSettlement(
      [shipment({ collections: [{ amount: 180000, status: 'VOIDED' }] })],
      'PYG',
    );
    expect(snapshot.collectedAmount).toBe(0);
    expect(snapshot.differenceAmount).toBe(-180000);
  });

  it('keeps recipient data out of the snapshot', () => {
    const snapshot = calculateSettlement([shipment({})], 'PYG');
    expect(JSON.stringify(snapshot)).not.toMatch(/recipient|address|phone/i);
  });
});
