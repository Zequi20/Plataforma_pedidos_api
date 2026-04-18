import { Prisma, PrismaClient } from '#prisma/client';

const prisma = new PrismaClient();

const seedProducts = [
  {
    id: 1111,
    merchantId: 1,
    sku: 'SKU-100',
    name: 'Demo Burger',
    description: 'Hamburguesa clásica con queso',
    price: new Prisma.Decimal(7.5),
    currency: 'PYG',
    available: true,
    metadata: { category: 'food' }
  },
  {
    id: 3333,
    merchantId: 1,
    sku: 'SKU-200',
    name: 'Papas fritas',
    description: 'Porción mediana',
    price: new Prisma.Decimal(3.5),
    currency: 'PYG',
    available: true,
    metadata: { category: 'food' }
  },
  {
    id: 4444,
    merchantId: 1,
    type: 'SERVICE',
    sku: 'SRV-100',
    name: 'Entrega express',
    description: 'Servicio de entrega prioritaria en menos de 30 minutos',
    price: new Prisma.Decimal(5),
    currency: 'PYG',
    available: true,
    metadata: { category: 'service', durationMinutes: 30 }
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
  .finally(() => {
    void prisma.$disconnect();
  });
