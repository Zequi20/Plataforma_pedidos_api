import { describe, expect, it, vi } from 'vitest';

import { NotificationService } from '../../src/modules/notifications/notification-service';

describe('NotificationService deduplication', () => {
  it('checks first and marks only after a successful enqueue', async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const create = vi.fn().mockResolvedValue({
      eventId: 'event-1',
      userId: 42,
      createdAt: new Date(),
    });
    const service = new NotificationService({
      notificationDedup: { findUnique, create },
      notificationLog: { create: vi.fn() },
    } as never);

    expect(await service.isDeduplicated('event-1', 42)).toBe(false);
    expect(await service.markDeduplicated('event-1', 42)).toBe(true);
    expect(findUnique).toHaveBeenCalledWith({
      where: { eventId_userId: { eventId: 'event-1', userId: 42 } },
    });
    expect(create).toHaveBeenCalledWith({ data: { eventId: 'event-1', userId: 42 } });
  });

  it('treats a concurrent duplicate mark as already deduplicated', async () => {
    const service = new NotificationService({
      notificationDedup: {
        findUnique: vi.fn(),
        create: vi.fn().mockRejectedValue({ code: 'P2002' }),
      },
      notificationLog: { create: vi.fn() },
    } as never);

    expect(await service.markDeduplicated('event-1', 42)).toBe(false);
  });
});
