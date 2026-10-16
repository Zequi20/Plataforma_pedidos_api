import type { Prisma } from '#prisma/client';

import type { OutboxEvent } from '@apipedidos/shared';

export const persistOutboxEvent = async (
  tx: Prisma.TransactionClient,
  event: OutboxEvent<Prisma.InputJsonValue>,
): Promise<void> => {
  await tx.outboxEvent.create({
    data: {
      aggregateId: String(event.aggregateId),
      type: event.type,
      payload: event.payload,
      status: event.status,
      createdAt: new Date(event.createdAt),
      processedAt: event.processedAt ? new Date(event.processedAt) : null,
      retries: event.retries,
      error: null,
    },
  });
};
