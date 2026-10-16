import { OrderStatus, type Prisma, type PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';

const FINISHED_STATUSES = [OrderStatus.DELIVERED, OrderStatus.CANCELED];

/**
 * Erases a deleted customer's contact and location data from their orders.
 * Products, amounts and dates stay, anonymous, for accounting.
 *
 * Only finished orders are erased: an order still in progress needs its
 * address to be delivered, so the periodic sweep erases it once it finishes.
 */
export class CustomerDataEraser {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
  ) {}

  /** Handles `auth.user.deleted`. Safe to run more than once. */
  async forgetCustomer(userId: number, deletedAt: Date): Promise<number> {
    await this.prisma.deletedCustomer.upsert({
      where: { userId },
      update: {},
      create: { userId, deletedAt },
    });
    const erased = await this.eraseFinishedOrders([userId]);
    this.logger.info({ userId, erased }, 'Erased order data of deleted customer');
    return erased;
  }

  /** Erases orders of deleted customers that finished after the deletion. */
  async sweep(): Promise<number> {
    const customers = await this.prisma.deletedCustomer.findMany({ select: { userId: true } });
    if (customers.length === 0) return 0;

    const erased = await this.eraseFinishedOrders(customers.map(customer => customer.userId));
    if (erased > 0) {
      this.logger.info({ erased }, 'Erased order data of deleted customers in sweep');
    }
    return erased;
  }

  private async eraseFinishedOrders(customerIds: number[]): Promise<number> {
    const orders = await this.prisma.order.findMany({
      where: {
        customerId: { in: customerIds },
        status: { in: FINISHED_STATUSES },
        piiErasedAt: null,
      },
      select: { id: true },
    });
    if (orders.length === 0) return 0;

    const orderIds = orders.map(order => order.id);
    await this.prisma.$transaction([
      // Courier messages to the customer can quote the address or the name.
      this.prisma.orderOperationalMessage.deleteMany({ where: { orderId: { in: orderIds } } }),
      this.prisma.order.updateMany({
        where: { id: { in: orderIds }, piiErasedAt: null },
        data: {
          address: null,
          addressReference: null,
          deliveryLatitude: null,
          deliveryLongitude: null,
          contactPhone: null,
          notes: null,
          // Free-text description plus origin/destination of custom orders.
          customRequest: { piiErased: true } satisfies Prisma.InputJsonValue,
          piiErasedAt: new Date(),
        },
      }),
    ]);
    return orderIds.length;
  }
}
