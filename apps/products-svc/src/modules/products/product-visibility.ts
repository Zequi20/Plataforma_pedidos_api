import type { AuthenticatedUser } from '@apipedidos/shared';
import type { ProductAvailabilityStatus } from '#prisma/client';

export interface RequestedAvailabilityFilters {
  available?: boolean;
  availabilityStatus?: ProductAvailabilityStatus;
}

export interface ProductVisibilityFilters extends RequestedAvailabilityFilters {
  customerCatalogVisibleOnly?: boolean;
}

/**
 * Customer catalogs expose active, paused and out-of-stock items so the UI can
 * explain their state. Inactive items are administrative records and stay
 * hidden. Managers keep access to every state and their requested filters.
 */
export const availabilityFiltersForActor = (
  actor: AuthenticatedUser,
  requested: RequestedAvailabilityFilters,
): ProductVisibilityFilters => {
  const canManageCatalog = actor.roles.some(role => role === 'ADMIN' || role === 'MERCHANT');
  if (canManageCatalog) {
    return requested;
  }

  return {
    available: undefined,
    availabilityStatus: undefined,
    customerCatalogVisibleOnly: true,
  };
};
