/**
 * What the distributor owes the carrier when a route closes. Pure calculation over the final state
 * of each shipment and the collections still recorded (voided ones never count). The snapshot holds
 * guide numbers and amounts only, no recipient data, because it is kept after recipient data is
 * erased.
 */

export type SettlementShipmentStatus =
  | 'PENDING_RECEIPT'
  | 'RECEIVED'
  | 'MISSING'
  | 'DELIVERED'
  | 'FAILED'
  | 'RETURN_PENDING';

export interface SettlementShipmentInput {
  id: number;
  trackingNumber: string;
  senderName: string | null;
  remito: string | null;
  packages: number;
  amountToCollect: number;
  status: SettlementShipmentStatus;
  lastFailureReason: string | null;
  collections: { amount: number; status: 'RECORDED' | 'VOIDED' }[];
}

export interface SettlementLine {
  shipmentId: number;
  trackingNumber: string;
  senderName: string | null;
  remito: string | null;
  packages: number;
  amountToCollect: number;
  collected: number;
  difference: number;
}

export interface SettlementReturnLine {
  shipmentId: number;
  trackingNumber: string;
  senderName: string | null;
  remito: string | null;
  packages: number;
  amountToCollect: number;
  reason: string | null;
}

export interface SettlementSenderLine {
  senderName: string;
  delivered: number;
  returnPending: number;
  missing: number;
  expectedAmount: number;
  collectedAmount: number;
}

export interface SettlementSnapshot {
  currency: string;
  expectedAmount: number;
  collectedAmount: number;
  differenceAmount: number;
  counts: {
    shipments: number;
    delivered: number;
    returnPending: number;
    missing: number;
    deliveredWithCollectionDifference: number;
  };
  packages: { total: number; delivered: number; returnPending: number; missing: number };
  bySender: SettlementSenderLine[];
  delivered: SettlementLine[];
  toReturn: SettlementReturnLine[];
  missing: SettlementReturnLine[];
}

const UNKNOWN_SENDER = 'Sin remitente';

/**
 * Adds up the settlements of the routes a sheet was split into, as the carrier settles the sheet as
 * a whole: amounts, counts and packages are summed, senders merged by name and lines joined.
 */
export const mergeSettlements = (
  snapshots: readonly SettlementSnapshot[],
  currency: string,
): SettlementSnapshot => {
  const senders = new Map<string, SettlementSenderLine>();
  const merged: SettlementSnapshot = {
    currency,
    expectedAmount: 0,
    collectedAmount: 0,
    differenceAmount: 0,
    counts: { shipments: 0, delivered: 0, returnPending: 0, missing: 0, deliveredWithCollectionDifference: 0 },
    packages: { total: 0, delivered: 0, returnPending: 0, missing: 0 },
    bySender: [],
    delivered: [],
    toReturn: [],
    missing: [],
  };
  for (const snapshot of snapshots) {
    merged.expectedAmount += snapshot.expectedAmount;
    merged.collectedAmount += snapshot.collectedAmount;
    for (const key of Object.keys(merged.counts) as (keyof SettlementSnapshot['counts'])[]) {
      merged.counts[key] += snapshot.counts[key];
    }
    for (const key of Object.keys(merged.packages) as (keyof SettlementSnapshot['packages'])[]) {
      merged.packages[key] += snapshot.packages[key];
    }
    for (const line of snapshot.bySender) {
      const sender = senders.get(line.senderName) ?? { ...line, delivered: 0, returnPending: 0, missing: 0, expectedAmount: 0, collectedAmount: 0 };
      sender.delivered += line.delivered;
      sender.returnPending += line.returnPending;
      sender.missing += line.missing;
      sender.expectedAmount += line.expectedAmount;
      sender.collectedAmount += line.collectedAmount;
      senders.set(line.senderName, sender);
    }
    merged.delivered.push(...snapshot.delivered);
    merged.toReturn.push(...snapshot.toReturn);
    merged.missing.push(...snapshot.missing);
  }
  merged.differenceAmount = merged.collectedAmount - merged.expectedAmount;
  merged.bySender = Array.from(senders.values()).sort((a, b) => a.senderName.localeCompare(b.senderName));
  return merged;
};

/** Final status of a shipment when its route closes: whatever was not delivered goes back. */
export const closingStatusOf = (status: SettlementShipmentStatus): SettlementShipmentStatus =>
  status === 'RECEIVED' || status === 'FAILED' || status === 'PENDING_RECEIPT'
    ? 'RETURN_PENDING'
    : status;

export const calculateSettlement = (
  shipments: readonly SettlementShipmentInput[],
  currency: string,
): SettlementSnapshot => {
  const delivered: SettlementLine[] = [];
  const toReturn: SettlementReturnLine[] = [];
  const missing: SettlementReturnLine[] = [];
  const senders = new Map<string, SettlementSenderLine>();
  let collectedAmount = 0;

  for (const shipment of shipments) {
    const status = closingStatusOf(shipment.status);
    const collected = shipment.collections
      .filter(collection => collection.status === 'RECORDED')
      .reduce((sum, collection) => sum + collection.amount, 0);
    collectedAmount += collected;

    const senderName = shipment.senderName ?? UNKNOWN_SENDER;
    const sender = senders.get(senderName) ?? {
      senderName,
      delivered: 0,
      returnPending: 0,
      missing: 0,
      expectedAmount: 0,
      collectedAmount: 0,
    };
    sender.collectedAmount += collected;

    const base = {
      shipmentId: shipment.id,
      trackingNumber: shipment.trackingNumber,
      senderName: shipment.senderName,
      remito: shipment.remito,
      packages: shipment.packages,
      amountToCollect: shipment.amountToCollect,
    };

    if (status === 'DELIVERED') {
      delivered.push({ ...base, collected, difference: collected - shipment.amountToCollect });
      sender.delivered += 1;
      sender.expectedAmount += shipment.amountToCollect;
    } else if (status === 'MISSING') {
      missing.push({ ...base, reason: null });
      sender.missing += 1;
    } else {
      toReturn.push({ ...base, reason: shipment.lastFailureReason });
      sender.returnPending += 1;
    }
    senders.set(senderName, sender);
  }

  const expectedAmount = delivered.reduce((sum, line) => sum + line.amountToCollect, 0);
  const sumPackages = (lines: { packages: number }[]): number =>
    lines.reduce((sum, line) => sum + line.packages, 0);

  return {
    currency,
    expectedAmount,
    collectedAmount,
    differenceAmount: collectedAmount - expectedAmount,
    counts: {
      shipments: shipments.length,
      delivered: delivered.length,
      returnPending: toReturn.length,
      missing: missing.length,
      deliveredWithCollectionDifference: delivered.filter(line => line.difference !== 0).length,
    },
    packages: {
      total: sumPackages(delivered) + sumPackages(toReturn) + sumPackages(missing),
      delivered: sumPackages(delivered),
      returnPending: sumPackages(toReturn),
      missing: sumPackages(missing),
    },
    bySender: Array.from(senders.values()).sort((a, b) => a.senderName.localeCompare(b.senderName)),
    delivered,
    toReturn,
    missing,
  };
};

/** Collection state of one shipment from the collections still recorded. */
export const collectionStatusFor = (
  amountToCollect: number,
  recordedTotal: number,
): 'NOT_REQUIRED' | 'PENDING' | 'PARTIAL' | 'COLLECTED' => {
  if (amountToCollect <= 0) return recordedTotal > 0 ? 'COLLECTED' : 'NOT_REQUIRED';
  if (recordedTotal <= 0) return 'PENDING';
  return recordedTotal >= amountToCollect ? 'COLLECTED' : 'PARTIAL';
};
