import { DevicePlatform, PrismaClient } from '@prisma/client';

export interface RegisterDeviceInput {
  userId: string;
  fcmToken: string;
  platform: DevicePlatform;
}

export class DeviceService {
  constructor(private readonly prisma: PrismaClient) {}

  async registerDevice({ userId, fcmToken, platform }: RegisterDeviceInput) {
    return this.prisma.deviceToken.upsert({
      where: { fcmToken },
      update: {
        userId,
        platform,
        lastSeenAt: new Date()
      },
      create: {
        userId,
        platform,
        fcmToken
      }
    });
  }

  async unregisterDevice(fcmToken: string) {
    try {
      await this.prisma.deviceToken.delete({
        where: { fcmToken }
      });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2025') {
        throw error;
      }
    }
  }

  findTokensByUser(userId: string) {
    return this.prisma.deviceToken.findMany({
      where: { userId }
    });
  }

  async removeTokens(tokens: string[]): Promise<void> {
    if (tokens.length === 0) {
      return;
    }

    await this.prisma.deviceToken.deleteMany({
      where: {
        fcmToken: {
          in: tokens
        }
      }
    });
  }
}
