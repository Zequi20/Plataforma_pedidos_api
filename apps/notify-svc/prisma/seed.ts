import { NotificationChannel, NotificationStatus, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const seed = async () => {
  await prisma.notification.create({
    data: {
      recipient: 'customer@example.com',
      channel: NotificationChannel.EMAIL,
      subject: 'Welcome to ApiPedidos',
      body: 'Thanks for joining ApiPedidos!',
      status: NotificationStatus.SENT,
      sentAt: new Date()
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
