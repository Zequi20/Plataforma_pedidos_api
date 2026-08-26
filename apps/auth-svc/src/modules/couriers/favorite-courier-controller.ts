import type { Request, Response } from 'express';
import { z } from 'zod';

import type { CourierProfile } from './courier-service';
import type {
  FavoriteCourierProfile,
  FavoriteCourierService,
} from './favorite-courier-service';

const idSchema = z.coerce.number().int().positive();

const listQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.coerce.number().int().positive().optional(),
});

interface FavoriteCourierResponse {
  merchantId: number;
  courier: CourierProfile;
  favoritedAt: string;
}

const presentFavorite = (favorite: FavoriteCourierProfile): FavoriteCourierResponse => ({
  merchantId: favorite.merchantId,
  courier: {
    ...favorite.courier,
    user: { id: favorite.courier.user.id },
  },
  favoritedAt: favorite.favoritedAt.toISOString(),
});

export class FavoriteCourierController {
  constructor(private readonly favoriteCourierService: FavoriteCourierService) {}

  add = async (req: Request, res: Response): Promise<void> => {
    const merchantId = idSchema.parse(req.params.merchantId);
    const courierId = idSchema.parse(req.params.courierId);
    const favorite = await this.favoriteCourierService.addFavorite(merchantId, courierId);

    res.status(200).json(presentFavorite(favorite));
  };

  remove = async (req: Request, res: Response): Promise<void> => {
    const merchantId = idSchema.parse(req.params.merchantId);
    const courierId = idSchema.parse(req.params.courierId);
    await this.favoriteCourierService.removeFavorite(merchantId, courierId);

    res.status(204).send();
  };

  list = async (req: Request, res: Response): Promise<void> => {
    const merchantId = idSchema.parse(req.params.merchantId);
    const query = listQuerySchema.parse(req.query);
    const favorites = await this.favoriteCourierService.listFavorites(merchantId, query);

    res.status(200).json({
      data: favorites.map(presentFavorite),
      cursor: favorites.length > 0 ? favorites[favorites.length - 1].courier.id : null,
    });
  };
}
