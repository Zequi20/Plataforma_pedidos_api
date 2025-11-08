import type { PrismaClient as PrismaClientType } from '#prisma/client';
import prismaPkg from '#prisma/client';

import { env, isProduction } from '../env';

const { PrismaClient } = prismaPkg;

let prisma: PrismaClientType | undefined;

export const getPrismaClient = (): PrismaClientType => {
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
