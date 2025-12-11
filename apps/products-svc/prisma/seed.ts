import { Prisma, PrismaClient } from '#prisma/client';

const prisma = new PrismaClient();

const seedProducts = [
  {
    id: '11111111-1111-1111-1111-111111111111',
    merchantId: '22222222-2222-2222-2222-222222222222',
    sku: 'SKU-100',
    name: 'Demo Burger',
    description: 'Hamburguesa clásica con queso',
    price: new Prisma.Decimal(7.5),
    currency: 'USD',
    available: true,
    metadata: { category: 'food' }
  },
  {
    id: '33333333-3333-3333-3333-333333333333',
    merchantId: '22222222-2222-2222-2222-222222222222',
    sku: 'SKU-200',
    name: 'Papas fritas',
    description: 'Porción mediana',
    price: new Prisma.Decimal(3.5),
    currency: 'USD',
    available: true,
    metadata: { category: 'food' }
  }
];

const seed = async (): Promise<void> => {
  await prisma.product.createMany({
    data: seedProducts,
    skipDuplicates: true
  });
};

seed()
  .catch(error => {
    console.error('Products seed failed', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
