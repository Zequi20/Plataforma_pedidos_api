import type { PrismaClient } from '@prisma/client';

export const DEVICE_PLATFORM = {
  android: 'android',
  ios: 'ios',
  web: 'web'
} as const;

export type DevicePlatform = (typeof DEVICE_PLATFORM)[keyof typeof DEVICE_PLATFORM];

interface DeviceToken {
  id: string;
  userId: string;
  fcmToken: string;
  platform: DevicePlatform;
  lastSeenAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

interface DeviceTokenDelegate {
  upsert(args: {
    where: { fcmToken: string };
    update: { userId: string; platform: DevicePlatform; lastSeenAt: Date };
    create: { userId: string; platform: DevicePlatform; fcmToken: string };
  }): Promise<DeviceToken>;
  delete(args: { where: { fcmToken: string } }): Promise<DeviceToken>;
  findMany(args: { where: { userId: string } }): Promise<DeviceToken[]>;
  deleteMany(args: { where: { fcmToken: { in: string[] } } }): Promise<{ count: number }>;
}

interface DeviceTokenClient {
  deviceToken: DeviceTokenDelegate;
}

export interface RegisterDeviceInput {
  userId: string;
  fcmToken: string;
  platform: DevicePlatform;
}

export class DeviceService {
  private readonly deviceToken: DeviceTokenDelegate;

  constructor(private readonly prisma: PrismaClient) {
    this.deviceToken = (prisma as unknown as DeviceTokenClient).deviceToken;
  }

  async registerDevice({
    userId,
    fcmToken,
    platform
  }: RegisterDeviceInput): Promise<DeviceToken> {
    const device = await this.deviceToken.upsert({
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

    return device;
  }

  async unregisterDevice(fcmToken: string): Promise<void> {
    try {
      await this.deviceToken.delete({
        where: { fcmToken }
      });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2025') {
        throw error;
      }
    }
  }

  findTokensByUser(userId: string): Promise<DeviceToken[]> {
    return this.deviceToken.findMany({
      where: { userId }
    });
  }

  async removeTokens(tokens: string[]): Promise<void> {
    if (tokens.length === 0) {
      return;
    }

    await this.deviceToken.deleteMany({
      where: {
        fcmToken: {
          in: tokens
        }
      }
    });
  }
}
