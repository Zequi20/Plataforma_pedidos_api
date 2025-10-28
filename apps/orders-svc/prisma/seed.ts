import { PrismaClient, OrderStatus, Prisma } from '@prisma/client';

const prisma = new PrismaClient();

const seed = async (): Promise<void> => {
  await prisma.order.create({
    data: {
      customerId: 'customer-demo',
      merchantId: 'merchant-demo',
      courierId: null,
      status: OrderStatus.PLACED,
      items: [
        {
          sku: 'SKU-123',
          name: 'Demo Item',
          quantity: 2,
          unitPrice: 19.95
        }
      ],
      total: new Prisma.Decimal(39.9),
      currency: 'USD',
      address: '123 Main St, Springfield',
      notes: 'Seeded order',
      statusHistory: {
        create: {
          fromStatus: null,
          toStatus: OrderStatus.PLACED,
          changedBy: 'system'
        }
      }
    }
  });
};

seed()
  .catch(error => {
    console.error('Orders seed failed', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
