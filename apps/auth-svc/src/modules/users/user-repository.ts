import type { Prisma, PrismaClient, User } from '@prisma/client';

export type TransactionClient = PrismaClient | Prisma.TransactionClient;

interface CreateUserData {
  email: string;
  passwordHash: string;
  phone?: string | null;
  isActive?: boolean;
}

export class UserRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private getClient(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  create(data: CreateUserData, client?: TransactionClient) {
    const db = this.getClient(client);
    return db.user.create({
      data: {
        email: data.email.toLowerCase(),
        passwordHash: data.passwordHash,
        phone: data.phone ?? null,
        isActive: data.isActive ?? true
      }
    });
  }

  findByEmail(email: string, client?: TransactionClient) {
    const db = this.getClient(client);
    return db.user.findUnique({ where: { email: email.toLowerCase() } });
  }

  findById(id: string, client?: TransactionClient) {
    const db = this.getClient(client);
    return db.user.findUnique({ where: { id } });
  }

  findWithRolesById(id: string, client?: TransactionClient) {
    const db = this.getClient(client);

    return db.user.findUnique({
      where: { id },
      include: {
        roles: {
          include: {
            role: true
          },
          orderBy: { assignedAt: 'asc' }
        }
      }
    });
  }

  findWithRolesByEmail(email: string, client?: TransactionClient) {
    const db = this.getClient(client);

    return db.user.findUnique({
      where: { email: email.toLowerCase() },
      include: {
        roles: {
          include: {
            role: true
          },
          orderBy: { assignedAt: 'asc' }
        }
      }
    });
  }

  addRole(userId: string, roleId: string, assignedBy?: string, client?: TransactionClient) {
    const db = this.getClient(client);

    return db.userRole.upsert({
      where: {
        userId_roleId: {
          userId,
          roleId
        }
      },
      create: {
        userId,
        roleId,
        assignedBy: assignedBy ?? null
      },
      update: {}
    });
  }

  removeRole(userId: string, roleId: string, client?: TransactionClient) {
    const db = this.getClient(client);

    return db.userRole.delete({
      where: {
        userId_roleId: {
          userId,
          roleId
        }
      }
    });
  }

  listRoleIds(userId: string, client?: TransactionClient) {
    const db = this.getClient(client);

    return db.userRole.findMany({
      where: { userId },
      select: {
        roleId: true,
        role: true
      },
      orderBy: { assignedAt: 'asc' }
    });
  }

  updatePassword(userId: string, passwordHash: string, client?: TransactionClient) {
    const db = this.getClient(client);

    return db.user.update({
      where: { id: userId },
      data: { passwordHash }
    });
  }

  deactivateUser(userId: string, client?: TransactionClient) {
    const db = this.getClient(client);

    return db.user.update({
      where: { id: userId },
      data: { isActive: false }
    });
  }

  ensureUserExists(id: string, client?: TransactionClient): Promise<User> {
    const db = this.getClient(client);

    return db.user.findUniqueOrThrow({ where: { id } });
  }
}
