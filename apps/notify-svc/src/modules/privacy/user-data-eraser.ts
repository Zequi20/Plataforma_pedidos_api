import type { PrismaClient } from '#prisma/client';

export interface ErasedUserData {
  feedback: number;
  notificationLogs: number;
}

/**
 * Forgets what notify-svc keeps about a deleted account besides its device
 * tokens: app ratings (the comment is free text) and the notification log
 * (titles and bodies mention the user's orders).
 */
export class UserDataEraser {
  constructor(private readonly prisma: PrismaClient) {}

  async forgetUser(userId: number): Promise<ErasedUserData> {
    const [feedback, notificationLogs] = await this.prisma.$transaction([
      this.prisma.experienceFeedback.deleteMany({ where: { userId } }),
      this.prisma.notificationLog.deleteMany({ where: { userId } }),
    ]);
    return { feedback: feedback.count, notificationLogs: notificationLogs.count };
  }
}
