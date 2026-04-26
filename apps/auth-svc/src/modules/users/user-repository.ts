import type { Prisma, PrismaClient, User, UserRole, Role } from '#prisma/client';

export type TransactionClient = PrismaClient | Prisma.TransactionClient;

interface CreateUserData {
  email: string;
  passwordHash: string;
  nickname?: string | null;
  phone?: string | null;
  isActive?: boolean;
}

export type UserWithRoles = Prisma.UserGetPayload<{
  include: {
    roles: {
      include: {
        role: true;
      };
      orderBy: {
        assignedAt: 'asc';
      };
    };
    merchantMemberships: {
      include: {
        merchant: true;
      };
    };
    courierProfile: true;
  };
}>;

export class UserRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private getClient(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  create(data: CreateUserData, client?: TransactionClient): Promise<User> {
    const db = this.getClient(client);
    return db.user.create({
      data: {
        email: data.email.toLowerCase(),
        passwordHash: data.passwordHash,
        nickname: data.nickname ?? null,
        phone: data.phone ?? null,
        isActive: data.isActive ?? true,
      },
    });
  }

  findByEmail(email: string, client?: TransactionClient): Promise<User | null> {
    const db = this.getClient(client);
    return db.user.findUnique({ where: { email: email.toLowerCase() } });
  }

  findById(id: number, client?: TransactionClient): Promise<User | null> {
    const db = this.getClient(client);
    return db.user.findUnique({ where: { id } });
  }

  findWithRolesById(id: number, client?: TransactionClient): Promise<UserWithRoles | null> {
    const db = this.getClient(client);

    return db.user.findUnique({
      where: { id },
      include: {
        roles: {
          include: {
            role: true,
          },
          orderBy: { assignedAt: 'asc' },
        },
        merchantMemberships: {
          include: {
            merchant: true,
          },
        },
        courierProfile: true,
      },
    });
  }

  findWithRolesByEmail(email: string, client?: TransactionClient): Promise<UserWithRoles | null> {
    const db = this.getClient(client);

    return db.user.findUnique({
      where: { email: email.toLowerCase() },
      include: {
        roles: {
          include: {
            role: true,
          },
          orderBy: { assignedAt: 'asc' },
        },
        merchantMemberships: {
          include: {
            merchant: true,
          },
        },
        courierProfile: true,
      },
    });
  }

  listWithRoles(
    options: { take: number; cursor?: number },
    client?: TransactionClient,
  ): Promise<UserWithRoles[]> {
    const db = this.getClient(client);
    const cursor = options.cursor ? { id: options.cursor } : undefined;

    return db.user.findMany({
      take: options.take,
      include: {
        roles: {
          include: {
            role: true,
          },
          orderBy: { assignedAt: 'asc' },
        },
        merchantMemberships: {
          include: {
            merchant: true,
          },
        },
        courierProfile: true,
      },
      orderBy: { id: 'asc' },
      ...(cursor
        ? {
            skip: 1,
            cursor,
          }
        : {}),
    });
  }

  addRole(
    userId: number,
    roleId: number,
    assignedBy?: number | null,
    client?: TransactionClient,
  ): Promise<UserRole> {
    const db = this.getClient(client);

    return db.userRole.upsert({
      where: {
        userId_roleId: {
          userId,
          roleId,
        },
      },
      create: {
        userId,
        roleId,
        assignedBy: assignedBy ?? null,
      },
      update: {},
    });
  }

  removeRole(userId: number, roleId: number, client?: TransactionClient): Promise<UserRole> {
    const db = this.getClient(client);

    return db.userRole.delete({
      where: {
        userId_roleId: {
          userId,
          roleId,
        },
      },
    });
  }

  listRoleIds(
    userId: number,
    client?: TransactionClient,
  ): Promise<Array<{ roleId: number; role: Role }>> {
    const db = this.getClient(client);

    return db.userRole.findMany({
      where: { userId },
      select: {
        roleId: true,
        role: true,
      },
      orderBy: { assignedAt: 'asc' },
    });
  }

  updateUser(
    userId: number,
    data: { email?: string; nickname?: string | null; phone?: string | null },
    client?: TransactionClient,
  ): Promise<User> {
    const db = this.getClient(client);
    const update: Prisma.UserUpdateInput = {};

    if (data.email !== undefined) {
      update.email = data.email.toLowerCase();
    }

    if (data.nickname !== undefined) {
      update.nickname = data.nickname;
    }

    if (data.phone !== undefined) {
      update.phone = data.phone;
    }

    return db.user.update({
      where: { id: userId },
      data: update,
    });
  }

  updatePassword(userId: number, passwordHash: string, client?: TransactionClient): Promise<User> {
    const db = this.getClient(client);

    return db.user.update({
      where: { id: userId },
      data: { passwordHash },
    });
  }

  deactivateUser(userId: number, client?: TransactionClient): Promise<User> {
    const db = this.getClient(client);

    return db.user.update({
      where: { id: userId },
      data: { isActive: false },
    });
  }

  activateUser(userId: number, client?: TransactionClient): Promise<User> {
    const db = this.getClient(client);

    return db.user.update({
      where: { id: userId },
      data: { isActive: true },
    });
  }

  ensureUserExists(id: number, client?: TransactionClient): Promise<User> {
    const db = this.getClient(client);

    return db.user.findUniqueOrThrow({ where: { id } });
  }
}
