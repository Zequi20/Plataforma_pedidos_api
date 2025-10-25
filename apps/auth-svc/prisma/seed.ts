import { PrismaClient, RoleName } from '@prisma/client';
import bcrypt from 'bcrypt';

const prisma = new PrismaClient();

const seedRoles = async () => {
  const roleValues = Object.values(RoleName);

  for (const name of roleValues) {
    await prisma.role.upsert({
      where: { name },
      update: {},
      create: { name }
    });
  }
};

const seedAdminUser = async () => {
  const passwordHash = await bcrypt.hash('ChangeMe123!', 12);

  const admin = await prisma.user.upsert({
    where: { email: 'admin@apipedidos.local' },
    update: {},
    create: {
      email: 'admin@apipedidos.local',
      passwordHash,
      isActive: true
    }
  });

  const adminRole = await prisma.role.findUniqueOrThrow({
    where: { name: RoleName.ADMIN }
  });

  await prisma.userRole.upsert({
    where: {
      userId_roleId: {
        userId: admin.id,
        roleId: adminRole.id
      }
    },
    update: {},
    create: {
      userId: admin.id,
      roleId: adminRole.id
    }
  });
};

const seed = async () => {
  await seedRoles();
  await seedAdminUser();
};

seed()
  .catch(error => {
    console.error('Seed failed', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
