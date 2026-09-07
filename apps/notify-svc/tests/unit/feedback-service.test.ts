import { describe, expect, it, vi } from 'vitest';

import {
  FeedbackService,
  type ExperienceFeedbackRecord,
} from '../../src/modules/feedback/feedback-service';

const createdAt = new Date('2026-09-06T21:00:00.000Z');

const record = (overrides: Partial<ExperienceFeedbackRecord> = {}): ExperienceFeedbackRecord => ({
  id: 'b19623e2-3b76-4823-86ae-b579aa008faf',
  userId: 201,
  userType: 'CUSTOMER',
  rating: 5,
  comment: null,
  idempotencyKey: 'feedback-request-1',
  createdAt,
  updatedAt: createdAt,
  ...overrides,
});

describe('FeedbackService', () => {
  it('creates feedback with the normalized values supplied by the route', async () => {
    const stored = record();
    const create = vi.fn(async () => stored);
    const findUnique = vi.fn(async () => null);
    const service = new FeedbackService({
      experienceFeedback: { create, findUnique },
    } as never);

    const result = await service.create({
      userId: 201,
      userType: 'CUSTOMER',
      rating: 5,
      createdAt,
      idempotencyKey: 'feedback-request-1',
    });

    expect(result).toEqual({ feedback: stored, replayed: false });
    expect(create).toHaveBeenCalledWith({
      data: {
        userId: 201,
        userType: 'CUSTOMER',
        rating: 5,
        comment: null,
        idempotencyKey: 'feedback-request-1',
        createdAt,
      },
    });
  });

  it('returns the stored record when an idempotency key is replayed', async () => {
    const stored = record();
    const create = vi.fn();
    const findUnique = vi.fn(async () => stored);
    const service = new FeedbackService({
      experienceFeedback: { create, findUnique },
    } as never);

    const result = await service.create({
      userId: 201,
      userType: 'CUSTOMER',
      rating: 5,
      createdAt,
      idempotencyKey: 'feedback-request-1',
    });

    expect(result).toEqual({ feedback: stored, replayed: true });
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects an idempotency key replayed with a different payload', async () => {
    const service = new FeedbackService({
      experienceFeedback: {
        create: vi.fn(),
        findUnique: vi.fn(async () => record()),
      },
    } as never);

    await expect(
      service.create({
        userId: 201,
        userType: 'CUSTOMER',
        rating: 2,
        createdAt,
        idempotencyKey: 'feedback-request-1',
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
});
