import { PrismaClient, RoleName } from '#prisma/client';
import bcrypt from 'bcrypt';

const prisma = new PrismaClient();

const parseAdminEmails = (): string[] => {
  const raw =
    process.env.SEED_ADMIN_EMAILS ?? process.env.SEED_ADMIN_EMAIL ?? 'admin@apipedidos.local';

  const emails = raw
    .split(',')
    .map(entry => entry.trim().toLowerCase())
    .filter(Boolean);

  return emails.length > 0 ? Array.from(new Set(emails)) : ['admin@apipedidos.local'];
};

const seed = async (): Promise<void> => {
  const roleNames = Object.values(RoleName);
  const adminEmails = parseAdminEmails();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe123!';
  const adminPasswordHash = await bcrypt.hash(adminPassword, 12);

  await prisma.$transaction(
    async tx => {
      await Promise.all(
        roleNames.map(name =>
          tx.role.upsert({
            where: { name },
            update: {},
            create: { name },
          }),
        ),
      );

      const merchantTable = await tx.$queryRaw<Array<{ exists: boolean }>>`
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'auth' AND table_name = 'Merchant'
      ) as "exists";
    `;

      let demoMerchantId: number | null = null;
      if (merchantTable[0]?.exists) {
        const demoMerchant = await tx.merchant.upsert({
          where: { id: 1 },
          update: {},
          create: {
            id: 1,
            name: 'Merchant Demo',
            contactEmail: 'merchant@example.com',
            deliveryCost: 0,
            isOpen: true,
          },
        });
        demoMerchantId = demoMerchant.id;
      }

      const adminRole = await tx.role.findUnique({
        where: { name: RoleName.ADMIN },
      });

      if (!adminRole) {
        throw new Error('Admin role not found after seeding.');
      }

      for (const adminEmail of adminEmails) {
        const adminUser = await tx.user.upsert({
          where: { email: adminEmail },
          update: { isActive: true },
          create: {
            email: adminEmail,
            nickname: 'Admin Demo',
            passwordHash: adminPasswordHash,
            isActive: true,
          },
        });

        await tx.userRole.upsert({
          where: {
            userId_roleId: {
              userId: adminUser.id,
              roleId: adminRole.id,
            },
          },
          update: {},
          create: {
            userId: adminUser.id,
            roleId: adminRole.id,
            assignedBy: null,
          },
        });

        if (demoMerchantId) {
          await tx.merchantMember.upsert({
            where: {
              userId: adminUser.id,
            },
            update: {
              merchantId: demoMerchantId,
            },
            create: {
              merchantId: demoMerchantId,
              userId: adminUser.id,
              role: 'OWNER',
            },
          });
        }
      }
    },
    { maxWait: 10000, timeout: 30000 },
  );
};

seed()
  .catch(error => {
    console.error('Auth seed failed', error);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
