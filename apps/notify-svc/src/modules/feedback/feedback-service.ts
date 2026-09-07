import type { PrismaClient } from '#prisma/client';
import { HttpError } from '@apipedidos/shared';

export const FEEDBACK_USER_TYPE = {
  customer: 'CUSTOMER',
  driver: 'DRIVER',
} as const;

export type FeedbackUserType = (typeof FEEDBACK_USER_TYPE)[keyof typeof FEEDBACK_USER_TYPE];

export interface ExperienceFeedbackRecord {
  id: string;
  userId: number;
  userType: FeedbackUserType;
  rating: number;
  comment: string | null;
  idempotencyKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ExperienceFeedbackDelegate {
  create(args: {
    data: {
      userId: number;
      userType: FeedbackUserType;
      rating: number;
      comment: string | null;
      idempotencyKey?: string;
      createdAt: Date;
    };
  }): Promise<ExperienceFeedbackRecord>;
  findUnique(args: { where: { idempotencyKey: string } }): Promise<ExperienceFeedbackRecord | null>;
}

interface FeedbackClient {
  experienceFeedback: ExperienceFeedbackDelegate;
}

export interface CreateFeedbackInput {
  userId: number;
  userType: FeedbackUserType;
  rating: number;
  comment?: string;
  createdAt: Date;
  idempotencyKey?: string;
}

export interface CreateFeedbackResult {
  feedback: ExperienceFeedbackRecord;
  replayed: boolean;
}

const isUniqueConstraintViolation = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  return 'code' in error && error.code === 'P2002';
};

const sameFeedback = (feedback: ExperienceFeedbackRecord, input: CreateFeedbackInput): boolean => {
  return (
    feedback.userId === input.userId &&
    feedback.userType === input.userType &&
    feedback.rating === input.rating &&
    feedback.comment === (input.comment ?? null) &&
    feedback.createdAt.getTime() === input.createdAt.getTime()
  );
};

export class FeedbackService {
  private readonly feedback: ExperienceFeedbackDelegate;

  constructor(prisma: PrismaClient) {
    this.feedback = (prisma as unknown as FeedbackClient).experienceFeedback;
  }

  async create(input: CreateFeedbackInput): Promise<CreateFeedbackResult> {
    const idempotencyKey = input.idempotencyKey;
    if (idempotencyKey) {
      const existing = await this.feedback.findUnique({
        where: { idempotencyKey },
      });
      if (existing) return this.resolveReplay(existing, input);
    }

    try {
      const feedback = await this.feedback.create({
        data: {
          userId: input.userId,
          userType: input.userType,
          rating: input.rating,
          comment: input.comment ?? null,
          ...(idempotencyKey ? { idempotencyKey } : {}),
          createdAt: input.createdAt,
        },
      });
      return { feedback, replayed: false };
    } catch (error: unknown) {
      if (!idempotencyKey || !isUniqueConstraintViolation(error)) throw error;

      const existing = await this.feedback.findUnique({
        where: { idempotencyKey },
      });
      if (!existing) throw error;
      return this.resolveReplay(existing, input);
    }
  }

  private resolveReplay(
    existing: ExperienceFeedbackRecord,
    input: CreateFeedbackInput,
  ): CreateFeedbackResult {
    if (!sameFeedback(existing, input)) {
      throw new HttpError(409, {
        title: 'Idempotency conflict',
        detail: 'This Idempotency-Key was already used with a different feedback payload',
      });
    }

    return { feedback: existing, replayed: true };
  }
}
