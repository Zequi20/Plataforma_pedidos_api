import { PrismaClient } from '#prisma/client';

import { env, isProduction } from '../env';

let prisma: PrismaClient | undefined;

export const getPrismaClient = (): PrismaClient => {
  if (!prisma) {
    prisma = new PrismaClient({
      datasources: {
        db: {
          url: env.DATABASE_URL
        }
      },
      log: isProduction ? ['error'] : ['info', 'warn', 'error']
    });
  }

  return prisma;
};
