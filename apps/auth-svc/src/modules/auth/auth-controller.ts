import { Prisma } from '#prisma/client';
import type { PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';
import { z } from 'zod';

import { AUTH_EVENT_TYPES, createOutboxEvent, HttpError } from '@apipedidos/shared';
import type { AuthenticatedUser, OutboxEvent, Permission, RoleName } from '@apipedidos/shared';

import type { TokenPair, TokenService } from './token-service.js';
import type { PasswordResetService } from './password-reset-service.js';
import type { UserService, UserProfile } from '../users/user-service.js';
import {
  parseUserExpand,
  presentUser,
  type UserExpandField,
  type UserResponse,
} from '../users/user-presenter.js';

const roleValues = [
  'ADMIN',
  'MERCHANT',
  'COURIER',
  'CUSTOMER',
] as const satisfies readonly RoleName[];
const roleSchema = z.enum(roleValues);

const isRoleName = (value: unknown): value is RoleName =>
  typeof value === 'string' && (roleValues as readonly string[]).includes(value);

const normalizeRoles = (roles: unknown, role: unknown): RoleName[] => {
  if (Array.isArray(roles) && roles.every(isRoleName)) {
    return roles;
  }

  return isRoleName(role) ? [role] : [];
};

const normalizePermissions = (perms: unknown): Permission[] => {
  if (!Array.isArray(perms)) {
    return [];
  }

  return perms.filter((perm): perm is Permission => typeof perm === 'string');
};

const isAuthenticatedUser = (value: unknown): value is AuthenticatedUser => {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Partial<AuthenticatedUser>;
  return typeof candidate.id === 'number';
};

interface HttpRequest<TBody = unknown> {
  body: TBody;
  ip?: string;
  get(name: string): string | undefined;
  user?: AuthenticatedUser;
  query?: Record<string, unknown>;
}

interface HttpResponse<TBody = unknown> {
  status(code: number): this;
  json(body: TBody): this;
  send(body?: unknown): this;
}

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  nickname: z.string().min(1).max(255).optional().nullable(),
  phone: z.string().min(5).max(20).optional().nullable(),
  role: roleSchema.optional(),
  merchantId: z.coerce.number().int().positive().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10),
});

const passwordResetRequestSchema = z.object({
  email: z.string().email(),
});

const passwordResetConfirmSchema = z.object({
  token: z.string().min(10),
  newPassword: z.string().min(8),
});

const introspectSchema = z.object({
  token: z.string().min(10),
});

type ResponseUser = UserResponse;

type AuthTokensResponse = {
  user: ResponseUser;
  tokens: TokenPair;
};

type PasswordResetAcceptedResponse = {
  status: 'accepted';
};

type IntrospectionActiveResponse = {
  active: true;
  sub: number;
  roles: RoleName[];
  perms: Permission[];
  exp?: number;
  email?: string;
  merchantId?: number | null;
  courierId?: number | null;
};

type IntrospectionInactiveResponse = {
  active: false;
};

type IntrospectionResponse = IntrospectionActiveResponse | IntrospectionInactiveResponse;

type RegisterBody = z.infer<typeof registerSchema>;
type LoginBody = z.infer<typeof loginSchema>;
type RefreshBody = z.infer<typeof refreshSchema>;
type PasswordResetRequestBody = z.infer<typeof passwordResetRequestSchema>;
type PasswordResetConfirmBody = z.infer<typeof passwordResetConfirmSchema>;
type IntrospectionBody = z.infer<typeof introspectSchema>;

type RegisterRequest = HttpRequest<RegisterBody>;
type RegisterResponse = HttpResponse<AuthTokensResponse>;
type LoginRequest = HttpRequest<LoginBody>;
type LoginResponse = HttpResponse<AuthTokensResponse>;
type RefreshRequest = HttpRequest<RefreshBody>;
type RefreshResponse = HttpResponse<TokenPair>;
type LogoutRequest = HttpRequest<RefreshBody>;
type LogoutResponse = HttpResponse<void>;
type PasswordResetRequest = HttpRequest<PasswordResetRequestBody>;
type PasswordResetResponse = HttpResponse<PasswordResetAcceptedResponse>;
type PasswordResetConfirmRequest = HttpRequest<PasswordResetConfirmBody>;
type PasswordResetConfirmResponse = HttpResponse<void>;
type MeRequest = HttpRequest;
type MeResponse = HttpResponse<ResponseUser>;
type IntrospectionRequest = HttpRequest<IntrospectionBody>;
type IntrospectionResponseType = HttpResponse<IntrospectionResponse>;

const toResponseUser = (profile: UserProfile, expand: Set<UserExpandField>): ResponseUser =>
  presentUser(profile, expand);

const persistOutboxEvent = async (
  tx: Prisma.TransactionClient,
  event: OutboxEvent<Prisma.InputJsonValue>,
): Promise<void> => {
  await tx.outboxEvent.create({
    data: {
      aggregateId: String(event.aggregateId),
      type: event.type,
      payload: event.payload,
      status: event.status,
      createdAt: new Date(event.createdAt),
      processedAt: event.processedAt ? new Date(event.processedAt) : null,
      retries: event.retries,
      error: null,
    },
  });
};

interface TokenContext {
  ip?: string | null;
  userAgent?: string | null;
}

const buildTokenContext = (req: HttpRequest): TokenContext => ({
  ip: req.ip,
  userAgent: req.get('user-agent'),
});

export class AuthController {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
    private readonly userService: UserService,
    private readonly tokenService: TokenService,
    private readonly passwordResetService: PasswordResetService,
  ) {}

  register = async (req: RegisterRequest, res: RegisterResponse): Promise<void> => {
    const body = registerSchema.parse(req.body);

    const user = await this.prisma.$transaction(
      async (tx): Promise<UserProfile> => {
        const profile = await this.userService.registerUser(body, tx);
        const payload: Prisma.InputJsonValue = {
          userId: profile.id,
          email: profile.email,
          roles: profile.roles,
        };
        const event = createOutboxEvent<Prisma.InputJsonValue>(
          AUTH_EVENT_TYPES.USER_REGISTERED,
          String(profile.id),
          payload,
        );

        await persistOutboxEvent(tx, event);
        return profile;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );

    const tokens = await this.issueTokens(user, buildTokenContext(req));

    res.status(201).json({
      user: toResponseUser(user, new Set<UserExpandField>()),
      tokens,
    });
  };

  login = async (req: LoginRequest, res: LoginResponse): Promise<void> => {
    const body = loginSchema.parse(req.body);
    const user = await this.userService.verifyCredentials(body.email, body.password);
    const tokens = await this.issueTokens(user, buildTokenContext(req));

    res.status(200).json({
      user: toResponseUser(user, new Set<UserExpandField>()),
      tokens,
    });
  };

  refresh = async (req: RefreshRequest, res: RefreshResponse): Promise<void> => {
    const { refreshToken } = refreshSchema.parse(req.body);
    const tokens = await this.tokenService.refresh(refreshToken, buildTokenContext(req));
    res.status(200).json(tokens);
  };

  logout = async (req: LogoutRequest, res: LogoutResponse): Promise<void> => {
    const { refreshToken } = refreshSchema.parse(req.body);
    await this.tokenService.revoke(refreshToken);
    res.status(204).send();
  };

  requestPasswordReset = async (
    req: PasswordResetRequest,
    res: PasswordResetResponse,
  ): Promise<void> => {
    const { email } = passwordResetRequestSchema.parse(req.body);
    await this.passwordResetService.requestReset(email);
    res.status(202).json({ status: 'accepted' });
  };

  confirmPasswordReset = async (
    req: PasswordResetConfirmRequest,
    res: PasswordResetConfirmResponse,
  ): Promise<void> => {
    const { token, newPassword } = passwordResetConfirmSchema.parse(req.body);
    await this.passwordResetService.confirmReset(token, newPassword);
    res.status(204).send();
  };

  me = async (req: MeRequest, res: MeResponse): Promise<void> => {
    const userContext = req.user;

    if (!isAuthenticatedUser(userContext)) {
      throw new HttpError(401, {
        title: 'Unauthorized',
        detail: 'User session not found',
      });
    }

    const user = await this.userService.getUserProfileById(userContext.id);

    if (!user) {
      throw new HttpError(404, {
        title: 'User not found',
        detail: 'User no longer exists',
      });
    }

    const expand = parseUserExpand(req.query?.expand);
    res.status(200).json(toResponseUser(user, expand));
  };

  introspect = async (req: IntrospectionRequest, res: IntrospectionResponseType): Promise<void> => {
    const { token } = introspectSchema.parse(req.body);
    const result = await this.tokenService.verifyAccessToken(token);

    if (!result.active || !result.payload) {
      res.status(200).json({ active: false });
      return;
    }

    const { payload } = result;

    const roles = normalizeRoles(payload.roles, payload.role);
    const permissions = normalizePermissions(payload.perms);
    const subject = typeof payload.sub === 'string' ? Number(payload.sub) : payload.sub;
    if (!Number.isFinite(subject)) {
      res.status(200).json({ active: false });
      return;
    }

    const merchantId =
      typeof payload.merchantId === 'string'
        ? Number(payload.merchantId)
        : (payload.merchantId ?? null);
    const courierId =
      typeof payload.courierId === 'string'
        ? Number(payload.courierId)
        : (payload.courierId ?? null);

    res.status(200).json({
      active: true,
      sub: subject,
      roles,
      perms: permissions,
      exp: payload.exp,
      email: payload.email,
      merchantId: Number.isFinite(merchantId) ? merchantId : null,
      courierId: Number.isFinite(courierId) ? courierId : null,
    });
  };

  private issueTokens(user: UserProfile, ctx: TokenContext): Promise<TokenPair> {
    return this.tokenService.issueTokens(user, ctx);
  }
}
