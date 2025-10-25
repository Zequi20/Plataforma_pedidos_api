import { PrismaClient, Role } from '@prisma/client';
import bcrypt from 'bcrypt';

import { listPermissionsForRole } from '@apipedidos/shared';

const prisma = new PrismaClient();

const seed = async () => {
  const passwordHash = await bcrypt.hash('ChangeMe123!', 12);

  await prisma.user.upsert({
    where: { email: 'admin@apipedidos.local' },
    update: {},
    create: {
      email: 'admin@apipedidos.local',
      passwordHash,
      role: Role.ADMIN,
      permissions: listPermissionsForRole('ADMIN')
    }
  });
};

seed()
  .catch(error => {
    console.error('Seed failed', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
