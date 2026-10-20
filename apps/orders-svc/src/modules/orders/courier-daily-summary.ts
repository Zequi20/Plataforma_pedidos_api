import { OrderStatus, OrderType, Prisma, type PrismaClient } from '#prisma/client';

import type { BusinessDay } from './business-day';

export interface CourierDailyCurrencyFigures {
  currency: string;
  deliveredCount: number;
  /** Sum of order totals (purchase plus fee); it is not courier income. */
  orderTotal: string;
  ordersWithoutTotal: number;
  /** Delivery fees charged to customers on catalog orders. */
  deliveryFeeTotal: string;
  /** Deliveries whose fee is not recorded separately (custom orders, legacy rows). */
  deliveryFeeUnknownCount: number;
}

export interface CourierDailySummary {
  date: string;
  timeZone: string;
  from: string;
  to: string;
  /** Deliveries with an effective DELIVERED transition inside the civil day, all currencies. */
  deliveredCount: number;
  byCurrency: CourierDailyCurrencyFigures[];
  /**
   * Courier remuneration is out of scope for now (business decision, 2026-10-20): it is not
   * calculated, and neither the order total nor the customer fee is reported as income.
   */
  courierEarnings: { status: 'NOT_TRACKED'; amount: null };
}

/**
 * Daily figures for one courier, computed from every effective delivery of the day, not from a
 * page of the order list. The effective date is the DELIVERED status history entry; orders
 * without that entry (legacy rows) are not counted.
 */
export const loadCourierDailySummary = async (
  prisma: Pick<PrismaClient, 'order'>,
  courierId: number,
  day: BusinessDay,
): Promise<CourierDailySummary> => {
  const delivered = await prisma.order.findMany({
    where: {
      courierId,
      status: OrderStatus.DELIVERED,
      statusHistory: {
        some: { toStatus: OrderStatus.DELIVERED, changedAt: { gte: day.start, lt: day.end } },
      },
    },
    select: {
      id: true,
      orderType: true,
      currency: true,
      total: true,
      deliveryFee: true,
    },
  });

  const byCurrency = new Map<
    string,
    { count: number; total: Prisma.Decimal; noTotal: number; fees: Prisma.Decimal; noFee: number }
  >();
  for (const order of delivered) {
    const figures = byCurrency.get(order.currency) ?? {
      count: 0,
      total: new Prisma.Decimal(0),
      noTotal: 0,
      fees: new Prisma.Decimal(0),
      noFee: 0,
    };
    figures.count += 1;
    if (order.total) figures.total = figures.total.add(order.total);
    else figures.noTotal += 1;
    if (order.orderType === OrderType.CATALOG && order.deliveryFee) {
      figures.fees = figures.fees.add(order.deliveryFee);
    } else {
      figures.noFee += 1;
    }
    byCurrency.set(order.currency, figures);
  }

  return {
    date: day.date,
    timeZone: day.timeZone,
    from: day.start.toISOString(),
    to: day.end.toISOString(),
    deliveredCount: delivered.length,
    byCurrency: Array.from(byCurrency.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, figures]) => ({
        currency,
        deliveredCount: figures.count,
        orderTotal: figures.total.toString(),
        ordersWithoutTotal: figures.noTotal,
        deliveryFeeTotal: figures.fees.toString(),
        deliveryFeeUnknownCount: figures.noFee,
      })),
    courierEarnings: { status: 'NOT_TRACKED', amount: null },
  };
};
