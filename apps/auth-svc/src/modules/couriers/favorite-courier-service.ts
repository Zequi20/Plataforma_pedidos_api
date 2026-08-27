import type { PrismaClient } from '#prisma/client';

import { HttpError } from '@apipedidos/shared';

import { MerchantRepository } from '../merchants/merchant-repository';
import { CourierRepository } from './courier-repository';
import { mapCourierProfile, type CourierProfile } from './courier-service';
import {
  FavoriteCourierRepository,
  type FavoriteCourierWithCourier,
} from './favorite-courier-repository';

export interface FavoriteCourierProfile {
  merchantId: number;
  courier: CourierProfile;
  favoritedAt: Date;
}

export interface ListFavoriteCouriersFilters {
  limit?: number;
  cursor?: number;
}

const mapFavoriteCourier = (record: FavoriteCourierWithCourier): FavoriteCourierProfile => ({
  merchantId: record.merchantId,
  courier: mapCourierProfile(record.courier),
  favoritedAt: record.createdAt,
});

export class FavoriteCourierService {
  private readonly courierRepository: CourierRepository;
  private readonly favoriteCourierRepository: FavoriteCourierRepository;
  private readonly merchantRepository: MerchantRepository;

  constructor(private readonly prisma: PrismaClient) {
    this.courierRepository = new CourierRepository(prisma);
    this.favoriteCourierRepository = new FavoriteCourierRepository(prisma);
    this.merchantRepository = new MerchantRepository(prisma);
  }

  async addFavorite(merchantId: number, courierId: number): Promise<FavoriteCourierProfile> {
    return this.prisma.$transaction(async tx => {
      const [merchant, courier, operationalCourier] = await Promise.all([
        this.merchantRepository.findById(merchantId, tx),
        this.courierRepository.findById(courierId, tx),
        this.courierRepository.findOperationalById(courierId, tx),
      ]);

      if (!merchant) {
        throw new HttpError(404, {
          title: 'Merchant not found',
          detail: 'Merchant does not exist',
        });
      }

      if (!courier) {
        throw new HttpError(404, {
          title: 'Courier not found',
          detail: 'Courier does not exist',
        });
      }

      if (!operationalCourier) {
        throw new HttpError(409, {
          title: 'Courier unavailable',
          detail: 'Courier must have an active account and the COURIER role to be favorited',
        });
      }

      const favorite = await this.favoriteCourierRepository.upsert(merchantId, courierId, tx);
      return mapFavoriteCourier(favorite);
    });
  }

  async removeFavorite(merchantId: number, courierId: number): Promise<void> {
    const merchant = await this.merchantRepository.findById(merchantId);
    if (!merchant) {
      throw new HttpError(404, {
        title: 'Merchant not found',
        detail: 'Merchant does not exist',
      });
    }

    await this.favoriteCourierRepository.remove(merchantId, courierId);
  }

  async listFavorites(
    merchantId: number,
    filters: ListFavoriteCouriersFilters,
  ): Promise<FavoriteCourierProfile[]> {
    const merchant = await this.merchantRepository.findById(merchantId);
    if (!merchant) {
      throw new HttpError(404, {
        title: 'Merchant not found',
        detail: 'Merchant does not exist',
      });
    }

    const records = await this.favoriteCourierRepository.list(merchantId, {
      take: Math.min(filters.limit ?? 20, 100),
      cursor: filters.cursor,
    });
    return records.map(mapFavoriteCourier);
  }
}
