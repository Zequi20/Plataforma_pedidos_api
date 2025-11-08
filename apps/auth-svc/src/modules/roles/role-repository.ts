import type { PrismaClient, Role, RoleName } from '#prisma/client';

import type { TransactionClient } from '../users/user-repository';

export class RoleRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private getClient(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  list(client?: TransactionClient): Promise<Role[]> {
    const db = this.getClient(client);
    return db.role.findMany({
      orderBy: { name: 'asc' }
    });
  }

  findByName(name: RoleName, client?: TransactionClient): Promise<Role | null> {
    const db = this.getClient(client);
    return db.role.findUnique({ where: { name } });
  }

  ensureByName(name: RoleName, client?: TransactionClient): Promise<Role> {
    const db = this.getClient(client);
    return db.role.findUniqueOrThrow({ where: { name } });
  }
}
