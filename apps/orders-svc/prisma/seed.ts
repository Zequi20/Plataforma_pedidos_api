import { PrismaClient, OrderStatus, OrderFulfillmentType, Prisma } from '#prisma/client';

const prisma = new PrismaClient();

const seed = async (): Promise<void> => {
  const existingDemoOrder = await prisma.order.findFirst({
    where: {
      customerId: 201,
      merchantId: 1,
      notes: 'Seeded order',
    },
    select: { id: true },
  });

  if (existingDemoOrder) {
    return;
  }

  await prisma.order.create({
    data: {
      customerId: 201,
      merchantId: 1,
      courierId: null,
      fulfillmentType: OrderFulfillmentType.DELIVERY,
      status: OrderStatus.PLACED,
      items: [
        {
          sku: 'SKU-123',
          name: 'Demo Item',
          quantity: 2,
          unitPrice: 19.95,
        },
      ],
      total: new Prisma.Decimal(39.9),
      currency: 'PYG',
      address: '123 Main St, Springfield',
      notes: 'Seeded order',
      estimatedDeliveryAt: new Date(Date.now() + 30 * 60_000),
      statusHistory: {
        create: {
          fromStatus: null,
          toStatus: OrderStatus.PLACED,
          changedBy: 1,
        },
      },
    },
  });
};

seed()
  .catch(error => {
    console.error('Orders seed failed', error);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
