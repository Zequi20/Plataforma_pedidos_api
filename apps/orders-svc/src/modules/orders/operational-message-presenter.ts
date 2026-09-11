import type { OperationalMessageType, OrderOperationalMessage } from '#prisma/client';

export interface OperationalMessageResponse {
  id: number;
  orderId: number;
  senderId: number;
  courierId: number;
  type: OperationalMessageType;
  text: string;
  createdAt: string;
}

export const presentOperationalMessage = (
  message: OrderOperationalMessage,
): OperationalMessageResponse => ({
  id: message.id,
  orderId: message.orderId,
  senderId: message.senderId,
  courierId: message.courierId,
  type: message.type,
  text: message.text,
  createdAt: message.createdAt.toISOString(),
});
