import type { CourierOfferStatus } from '#prisma/client';

import type {
  CourierOfferWithOrder,
  OrderWithHistory,
} from './order-service';
import {
  presentOrder,
  type OrderReferenceLookup,
  type OrderResponse,
} from './order-presenter';

interface CourierOfferFields {
  id: number;
  orderId: number;
  courierId: number;
  round: number;
  sequence: number;
  merchantFavorite: boolean;
  status: CourierOfferStatus;
  offeredAt: Date;
  expiresAt: Date;
  respondedAt: Date | null;
}

export interface CourierOfferResponse {
  id: number;
  orderId: number;
  courierId: number;
  round: number;
  sequence: number;
  merchantFavorite: boolean;
  status: CourierOfferStatus;
  offeredAt: string;
  expiresAt: string;
  respondedAt: string | null;
  order?: OrderResponse;
}

export const presentCourierOffer = (
  offer: CourierOfferFields,
  order?: OrderWithHistory,
): CourierOfferResponse => ({
  id: offer.id,
  orderId: offer.orderId,
  courierId: offer.courierId,
  round: offer.round,
  sequence: offer.sequence,
  merchantFavorite: offer.merchantFavorite,
  status: offer.status,
  offeredAt: offer.offeredAt.toISOString(),
  expiresAt: offer.expiresAt.toISOString(),
  respondedAt: offer.respondedAt?.toISOString() ?? null,
  ...(order ? { order: presentOrder(order) } : {}),
});

export const presentCurrentCourierOffer = (
  offer: CourierOfferWithOrder,
  refs?: OrderReferenceLookup,
): CourierOfferResponse => ({
  ...presentCourierOffer(offer),
  order: presentOrder(offer.order, refs),
});
