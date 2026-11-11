import {
  CollectionMethod,
  DeliveryFailureReason,
  DeliveryRouteStatus,
  ShipmentCollectionStatus,
  ShipmentStatus,
} from '#prisma/client';
import {
  COLLECTION_METHOD_VALUES,
  DELIVERY_FAILURE_REASON_VALUES,
  DELIVERY_ROUTE_STATUS_VALUES,
  hasPermission,
  listPermissionsForRole,
  LOGISTICS_CONTRACT,
  SHIPMENT_COLLECTION_STATUS_VALUES,
  SHIPMENT_STATUS_VALUES,
  type AuthenticatedUser,
} from '@apipedidos/shared';
import { describe, expect, it } from 'vitest';

import { buildOpenApiSpecification } from '../../src/swagger';

describe('logistics contract', () => {
  it('uses exactly the values of the database enums', () => {
    expect([...SHIPMENT_STATUS_VALUES].sort()).toEqual(Object.values(ShipmentStatus).sort());
    expect([...SHIPMENT_COLLECTION_STATUS_VALUES].sort()).toEqual(
      Object.values(ShipmentCollectionStatus).sort(),
    );
    expect([...DELIVERY_ROUTE_STATUS_VALUES].sort()).toEqual(Object.values(DeliveryRouteStatus).sort());
    expect([...DELIVERY_FAILURE_REASON_VALUES].sort()).toEqual(
      Object.values(DeliveryFailureReason).sort(),
    );
    expect([...COLLECTION_METHOD_VALUES].sort()).toEqual(Object.values(CollectionMethod).sort());
  });

  it('labels every status and reason in Spanish', () => {
    for (const status of SHIPMENT_STATUS_VALUES) {
      expect(LOGISTICS_CONTRACT.labels.shipmentStatus[status]).toBeTruthy();
    }
    for (const reason of LOGISTICS_CONTRACT.failureReasons) {
      expect(reason.label).toBeTruthy();
    }
    expect(LOGISTICS_CONTRACT.failureReasons.find(reason => reason.code === 'OTHER')?.requiresNote).toBe(
      true,
    );
  });
});

describe('logistics permissions', () => {
  const user = (role: AuthenticatedUser['role']): AuthenticatedUser => ({
    id: 1,
    role,
    roles: [role],
    permissions: [],
  });

  it('lets admins manage and couriers read and execute', () => {
    expect(listPermissionsForRole('ADMIN')).toEqual(
      expect.arrayContaining(['logistics:manage', 'logistics:read', 'logistics:execute']),
    );
    expect(hasPermission(user('COURIER'), 'logistics:execute')).toBe(true);
    expect(hasPermission(user('COURIER'), 'logistics:read')).toBe(true);
    expect(hasPermission(user('COURIER'), 'logistics:manage')).toBe(false);
  });

  it('gives customers and merchants nothing', () => {
    for (const role of ['CUSTOMER', 'MERCHANT'] as const) {
      expect(listPermissionsForRole(role).filter(permission => permission.startsWith('logistics:'))).toEqual(
        [],
      );
    }
  });
});

describe('logistics OpenAPI', () => {
  const spec = buildOpenApiSpecification() as { paths: Record<string, Record<string, unknown>> };

  it('documents the logistics endpoints', () => {
    expect(spec.paths['/logistics/imports']?.post).toBeDefined();
    expect(spec.paths['/logistics/imports/{importId}/confirm']?.post).toBeDefined();
    expect(spec.paths['/logistics/routes/current']?.get).toBeDefined();
    expect(spec.paths['/logistics/shipments/{shipmentId}/attempts']?.post).toBeDefined();
    expect(spec.paths['/logistics/routes/{routeId}/close']?.post).toBeDefined();
    expect(spec.paths['/logistics/collections/{collectionId}/void']?.post).toBeDefined();
  });
});
