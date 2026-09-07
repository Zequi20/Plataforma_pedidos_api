import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { Router } from 'express';
import type { PrismaClient } from '#prisma/client';
import { HttpError, type AuthenticatedUser, type RoleName } from '@apipedidos/shared';
import { z } from 'zod';

import {
  FeedbackService,
  FEEDBACK_USER_TYPE,
  type FeedbackUserType,
} from '../modules/feedback/feedback-service';

interface FeedbackRoutesDependencies {
  prisma: PrismaClient;
  authenticate: RequestHandler;
}

const feedbackSchema = z.object({
  // Accepted for backwards compatibility. The authenticated token remains authoritative.
  userId: z.union([z.coerce.number().int().positive(), z.string().trim().min(1)]).optional(),
  userType: z.enum([FEEDBACK_USER_TYPE.customer, FEEDBACK_USER_TYPE.driver]),
  rating: z.coerce.number().int().min(1).max(5),
  comment: z.string().trim().max(500).optional().nullable(),
  createdAt: z.coerce.date(),
});

const idempotencyKeySchema = z.string().trim().min(1).max(255);

type RequestWithUser = Request & { user?: AuthenticatedUser };
type AsyncRouteHandler = (req: RequestWithUser, res: Response) => Promise<void>;

const asyncHandler =
  (handler: AsyncRouteHandler): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    void handler(req, res).catch(next);
  };

const requiredRoleFor = (userType: FeedbackUserType): RoleName =>
  userType === FEEDBACK_USER_TYPE.driver ? 'COURIER' : 'CUSTOMER';

const assertUserTypeAllowed = (actor: AuthenticatedUser, userType: FeedbackUserType): void => {
  const roles = actor.roles.length > 0 ? actor.roles : [actor.role];
  if (roles.includes(requiredRoleFor(userType))) return;

  throw new HttpError(403, {
    title: 'Forbidden',
    detail: 'The authenticated account cannot submit feedback for this user type',
  });
};

export const registerFeedbackRoutes = (app: Express, deps: FeedbackRoutesDependencies): void => {
  const router = Router();
  const feedbackService = new FeedbackService(deps.prisma);

  const handleCreate: AsyncRouteHandler = async (req, res) => {
    const actor = req.user;
    if (!actor) {
      throw new HttpError(401, {
        title: 'Unauthorized',
        detail: 'User session missing',
      });
    }

    const body = feedbackSchema.parse(req.body);
    assertUserTypeAllowed(actor, body.userType);
    const rawIdempotencyKey = req.header('idempotency-key');
    const idempotencyKey = rawIdempotencyKey
      ? idempotencyKeySchema.parse(rawIdempotencyKey)
      : undefined;
    const normalizedComment = body.comment?.trim();

    const result = await feedbackService.create({
      userId: actor.id,
      userType: body.userType,
      rating: body.rating,
      ...(normalizedComment ? { comment: normalizedComment } : {}),
      createdAt: body.createdAt,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });

    if (result.replayed) res.setHeader('x-idempotent-replay', 'true');
    res.status(201).json({
      id: result.feedback.id,
      userId: result.feedback.userId,
      userType: result.feedback.userType,
      rating: result.feedback.rating,
      comment: result.feedback.comment,
      createdAt: result.feedback.createdAt,
    });
  };

  router.post('/feedback', deps.authenticate, asyncHandler(handleCreate));
  app.use('/api/v1', router);
};
