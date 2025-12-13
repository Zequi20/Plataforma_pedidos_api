import { PrismaClient, RoleName } from '#prisma/client';

const prisma = new PrismaClient();

const seed = async (): Promise<void> => {
  const roleNames = Object.values(RoleName);

  await prisma.$transaction(
    roleNames.map(name =>
      prisma.role.upsert({
        where: { name },
        update: {},
        create: { name }
      })
    )
  );

  await prisma.merchant.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      name: 'Merchant Demo',
      contactEmail: 'merchant@example.com'
    }
  });
};

seed()
  .catch(error => {
    console.error('Auth seed failed', error);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
