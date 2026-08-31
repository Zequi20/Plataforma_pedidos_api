import type { AuthClient } from '../auth/auth-client';
import type { CourierAssignmentCandidate } from './courier-assignment';

export const loadOperationalCourierCandidates = async (
  authClient: AuthClient,
  merchantId: number | null,
): Promise<CourierAssignmentCandidate[]> => {
  const references = await authClient.lookupReferences({
    allCouriers: true,
    ...(merchantId ? { favoriteForMerchantId: merchantId } : {}),
  });

  return references.couriers.flatMap(courier =>
    courier.user?.id
      ? [
          {
            id: courier.id,
            userId: courier.user.id,
            isFavorite: courier.isFavorite === true,
          },
        ]
      : [],
  );
};

export const loadMerchantAutomaticConfirmation = async (
  authClient: AuthClient,
  merchantId: number,
): Promise<boolean> => {
  const references = await authClient.lookupReferences({ merchantIds: [merchantId] });
  const merchant = references.merchants.find(candidate => candidate.id === merchantId);
  return merchant?.autoConfirmOrders === true;
};

export const loadCatalogAutomaticAssignmentContext = async (
  authClient: AuthClient,
  merchantId: number,
): Promise<{
  courierCandidates: CourierAssignmentCandidate[];
  autoConfirmOrders: boolean;
}> => {
  const references = await authClient.lookupReferences({
    merchantIds: [merchantId],
    allCouriers: true,
    favoriteForMerchantId: merchantId,
  });
  const merchant = references.merchants.find(candidate => candidate.id === merchantId);

  return {
    autoConfirmOrders: merchant?.autoConfirmOrders === true,
    courierCandidates: references.couriers.flatMap(courier =>
      courier.user?.id
        ? [
            {
              id: courier.id,
              userId: courier.user.id,
              isFavorite: courier.isFavorite === true,
            },
          ]
        : [],
    ),
  };
};
