import type { PrismaClient } from '#prisma/client';

export const DEVICE_PLATFORM = {
  android: 'android',
  ios: 'ios',
  web: 'web',
} as const;

export type DevicePlatform = (typeof DEVICE_PLATFORM)[keyof typeof DEVICE_PLATFORM];

interface DeviceToken {
  id: string;
  userId: number;
  fcmToken: string;
  platform: DevicePlatform;
  lastSeenAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

interface DeviceTokenDelegate {
  upsert(args: {
    where: { fcmToken: string };
    update: { userId: number; platform: DevicePlatform; lastSeenAt: Date };
    create: { userId: number; platform: DevicePlatform; fcmToken: string };
  }): Promise<DeviceToken>;
  findMany(args: { where: { userId: number } }): Promise<DeviceToken[]>;
  deleteMany(args: {
    where: {
      userId?: number;
      fcmToken?: string | { in: string[] };
    };
  }): Promise<{ count: number }>;
}

interface DeviceTokenClient {
  deviceToken: DeviceTokenDelegate;
}

export interface RegisterDeviceInput {
  userId: number;
  fcmToken: string;
  platform: DevicePlatform;
}

export class DeviceService {
  private readonly deviceToken: DeviceTokenDelegate;

  constructor(private readonly prisma: PrismaClient) {
    this.deviceToken = (prisma as unknown as DeviceTokenClient).deviceToken;
  }

  async registerDevice({ userId, fcmToken, platform }: RegisterDeviceInput): Promise<DeviceToken> {
    const device = await this.deviceToken.upsert({
      where: { fcmToken },
      update: {
        userId,
        platform,
        lastSeenAt: new Date(),
      },
      create: {
        userId,
        platform,
        fcmToken,
      },
    });

    return device;
  }

  async unregisterDevice(userId: number, fcmToken: string): Promise<void> {
    await this.deviceToken.deleteMany({
      where: {
        userId,
        fcmToken,
      },
    });
  }

  findTokensByUser(userId: number): Promise<DeviceToken[]> {
    return this.deviceToken.findMany({
      where: { userId },
    });
  }

  async removeAllForUser(userId: number): Promise<number> {
    const result = await this.deviceToken.deleteMany({
      where: { userId },
    });

    return result.count;
  }

  async removeTokens(tokens: string[]): Promise<void> {
    if (tokens.length === 0) {
      return;
    }

    await this.deviceToken.deleteMany({
      where: {
        fcmToken: {
          in: tokens,
        },
      },
    });
  }
}
