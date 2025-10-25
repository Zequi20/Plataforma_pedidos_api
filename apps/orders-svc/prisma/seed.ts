import { PrismaClient, OrderStatus } from '@prisma/client';

const prisma = new PrismaClient();

const seed = async () => {
  await prisma.order.create({
    data: {
      merchantId: 'merchant-1',
      customerId: 'customer-1',
      status: OrderStatus.PENDING,
      totalAmount: 42.5,
      currency: 'USD',
      notes: 'Sample order',
      items: {
        create: [
          {
            name: 'Sample Item',
            quantity: 1,
            price: 42.5
          }
        ]
      },
      statusHistory: {
        create: {
          status: OrderStatus.PENDING,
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
