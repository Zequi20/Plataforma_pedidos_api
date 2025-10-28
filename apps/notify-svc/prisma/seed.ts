import { DevicePlatform, NotificationChannel, NotificationStatus, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const seed = async (): Promise<void> => {
  await prisma.deviceToken.upsert({
    where: { fcmToken: 'demo-token-123' },
    update: {
      lastSeenAt: new Date()
    },
    create: {
      userId: 'demo-user',
      platform: DevicePlatform.web,
      fcmToken: 'demo-token-123'
    }
  });

  await prisma.notificationLog.create({
    data: {
      userId: 'demo-user',
      channel: NotificationChannel.push,
      template: 'welcome',
      payload: {
        title: 'Bienvenido',
        body: 'Gracias por unirte a ApiPedidos',
        data: { deepLink: '/home' }
      },
      status: NotificationStatus.SENT
    }
  });
};

seed()
  .catch(error => {
    console.error('Notify seed failed', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
