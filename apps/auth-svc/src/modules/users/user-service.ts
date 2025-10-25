import { Prisma, PrismaClient, Role } from '@prisma/client';
import bcrypt from 'bcrypt';
import type { Logger } from 'pino';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';

import { HttpError, listPermissionsForRole } from '@apipedidos/shared';

interface CreateUserInput {
  email: string;
  password: string;
  role: Role;
}

type TransactionClient = PrismaClient | Prisma.TransactionClient;

export class UserService {
  constructor(private readonly prisma: PrismaClient, private readonly logger: Logger) {}

  async registerUser({ email, password, role }: CreateUserInput, client?: TransactionClient) {
    const db = client ?? this.prisma;
    const passwordHash = await bcrypt.hash(password, 12);

    try {
      const user = await db.user.create({
        data: {
          email: email.toLowerCase(),
          passwordHash,
          role,
          permissions: listPermissionsForRole(role)
        }
      });

      return user;
    } catch (error) {
      if (error instanceof PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new HttpError(409, {
          title: 'Email already registered',
          detail: 'An account with this email already exists'
        });
      }

      this.logger.error({ error }, 'Failed to create user');
      throw error;
    }
  }

  async verifyCredentials(email: string, password: string) {
    const user = await this.prisma.user.findUnique({
      where: { email: email.toLowerCase() }
    });

    if (!user) {
      throw new HttpError(401, {
        title: 'Invalid credentials',
        detail: 'Incorrect email or password'
      });
    }

    const isValid = await bcrypt.compare(password, user.passwordHash);

    if (!isValid) {
      throw new HttpError(401, {
        title: 'Invalid credentials',
        detail: 'Incorrect email or password'
      });
    }

    return user;
  }

  getUserById(id: string, client?: TransactionClient) {
    const db = client ?? this.prisma;
    return db.user.findUnique({ where: { id } });
  }
}
