import type { Request, Response } from 'express';
import { z } from 'zod';

import type { LookupService } from './lookup-service';

const lookupSchema = z.object({
  userIds: z.array(z.coerce.number().int().positive()).optional(),
  merchantIds: z.array(z.coerce.number().int().positive()).optional(),
  courierIds: z.array(z.coerce.number().int().positive()).optional(),
  allCouriers: z.boolean().optional(),
  operationalCouriersOnly: z.boolean().optional(),
  favoriteForMerchantId: z.coerce.number().int().positive().optional(),
});

export class LookupController {
  constructor(private readonly lookupService: LookupService) {}

  lookup = async (req: Request, res: Response): Promise<void> => {
    const body = lookupSchema.parse(req.body);
    const result = await this.lookupService.lookup(body);
    res.status(200).json(result);
  };
}
