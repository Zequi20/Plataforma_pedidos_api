type OpenApiDocument = {
  openapi: string;
  info: {
    title: string;
    version: string;
    description: string;
  };
  servers: Array<{
    url: string;
    description: string;
  }>;
  components: {
    securitySchemes: Record<
      string,
      {
        type: 'http';
        scheme: string;
        bearerFormat?: string;
      }
    >;
    schemas: Record<string, unknown>;
  };
  paths: Record<string, unknown>;
};

import { applyRfc9457ToOpenApi } from '@apipedidos/shared';

import { env } from './env';

export const buildOpenApiSpecification = (): OpenApiDocument => {
  const baseUrl = `http://localhost:${env.PORT}/api/v1`;

  const document: OpenApiDocument = {
    openapi: '3.1.0',
    info: {
      title: 'Auth Service API',
      version: '1.0.0',
      description: 'Authentication, authorization, and RBAC management for ApiPedidos',
    },
    servers: [
      {
        url: baseUrl,
        description: 'Local development',
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
      schemas: {
        Problem: {
          type: 'object',
          properties: {
            type: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'integer' },
            detail: { type: 'string' },
            instance: { type: 'string' },
          },
        },
        EntityReference: {
          type: 'object',
          properties: {
            id: { type: 'integer', format: 'int32' },
            email: { type: 'string', format: 'email' },
            nickname: { type: 'string', nullable: true },
            name: { type: 'string' },
            phone: { type: 'string' },
          },
          required: ['id'],
        },
        MerchantReference: {
          type: 'object',
          properties: {
            id: { type: 'integer', format: 'int32' },
            userId: {
              type: 'integer',
              format: 'int32',
              description: 'User ID associated with the merchant profile for notifications',
            },
            name: { type: 'string' },
            contactEmail: { type: 'string', format: 'email', nullable: true },
            deliveryCost: { type: 'number', minimum: 0 },
            isOpen: { type: 'boolean' },
            autoConfirmOrders: {
              type: 'boolean',
              description:
                'Automatically confirms catalog delivery orders before delayed courier assignment.',
            },
            metadata: { type: 'object', additionalProperties: true, nullable: true },
            email: { type: 'string', format: 'email' },
          },
          required: ['id', 'name'],
        },
        CourierReference: {
          type: 'object',
          properties: {
            id: { type: 'integer', format: 'int32' },
            name: { type: 'string' },
            user: { $ref: '#/components/schemas/EntityReference' },
            available: {
              type: 'boolean',
              description: 'Courier preference for accepting new assignments',
            },
            isOnline: {
              type: 'boolean',
              description: 'True only when available and backed by a live WebSocket presence',
            },
            isFavorite: {
              type: 'boolean',
              description: 'Present when favoriteForMerchantId was supplied to the internal lookup',
            },
          },
          required: ['id'],
        },
        User: {
          type: 'object',
          properties: {
            id: { type: 'integer', format: 'int32' },
            email: { type: 'string', format: 'email' },
            nickname: { type: 'string', nullable: true },
            phone: { type: 'string', nullable: true },
            isActive: { type: 'boolean' },
            merchant: { $ref: '#/components/schemas/EntityReference', nullable: true },
            courier: { $ref: '#/components/schemas/CourierReference', nullable: true },
            roles: {
              type: 'array',
              items: {
                type: 'string',
                enum: ['ADMIN', 'MERCHANT', 'COURIER', 'CUSTOMER'],
              },
            },
            permissions: {
              type: 'array',
              items: { type: 'string' },
            },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
          required: ['id', 'email', 'isActive', 'roles', 'permissions', 'createdAt', 'updatedAt'],
        },
        TokenPair: {
          type: 'object',
          properties: {
            accessToken: { type: 'string' },
            refreshToken: { type: 'string' },
          },
          required: ['accessToken', 'refreshToken'],
        },
        RegisterRequest: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
            password: { type: 'string', minLength: 8 },
            nickname: { type: 'string', minLength: 1, maxLength: 255, nullable: true },
            phone: { type: 'string' },
            role: {
              type: 'string',
              enum: ['ADMIN', 'MERCHANT', 'COURIER', 'CUSTOMER'],
            },
            merchantId: {
              type: 'integer',
              format: 'int32',
              description: 'Not allowed when role is COURIER',
            },
          },
          required: ['email', 'password'],
        },
        UpdateUserRequest: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
            nickname: { type: 'string', minLength: 1, maxLength: 255, nullable: true },
            phone: { type: 'string', minLength: 5, maxLength: 20, nullable: true },
            merchantId: { type: 'integer', format: 'int32', nullable: true },
          },
          minProperties: 1,
        },
        UpdateUserPasswordRequest: {
          type: 'object',
          properties: {
            newPassword: { type: 'string', minLength: 8 },
          },
          required: ['newPassword'],
        },
        LoginRequest: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
            password: { type: 'string', minLength: 1 },
          },
          required: ['email', 'password'],
        },
        GoogleSignInRequest: {
          type: 'object',
          properties: {
            idToken: {
              type: 'string',
              description:
                'Google ID token obtained in the app with the Web client ID as serverClientId',
            },
          },
          required: ['idToken'],
        },
        UpdateMeRequest: {
          type: 'object',
          properties: {
            nickname: { type: 'string', minLength: 1, maxLength: 255, nullable: true },
            phone: { type: 'string', minLength: 5, maxLength: 20, nullable: true },
          },
          minProperties: 1,
        },
        RefreshRequest: {
          type: 'object',
          properties: {
            refreshToken: { type: 'string' },
          },
          required: ['refreshToken'],
        },
        PasswordResetRequest: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
          },
          required: ['email'],
        },
        PasswordResetConfirmRequest: {
          type: 'object',
          description:
            'Send `email` + `code` (6 digits emailed to the user, 30 min, 5 attempts) or the legacy `token`.',
          properties: {
            email: { type: 'string', format: 'email' },
            code: { type: 'string', pattern: '^\\d{6}$', example: '042817' },
            token: { type: 'string' },
            newPassword: { type: 'string', minLength: 8 },
          },
          required: ['newPassword'],
        },
        RoleAssignmentRequest: {
          type: 'object',
          properties: {
            userId: { type: 'integer', format: 'int32' },
            role: {
              type: 'string',
              enum: ['ADMIN', 'MERCHANT', 'COURIER', 'CUSTOMER'],
            },
          },
          required: ['userId', 'role'],
        },
        Courier: {
          type: 'object',
          properties: {
            id: { type: 'integer', format: 'int32' },
            name: { type: 'string', nullable: true },
            user: { $ref: '#/components/schemas/EntityReference' },
            isActive: { type: 'boolean' },
            available: {
              type: 'boolean',
              description: 'Whether the courier accepts new assignments while online',
            },
            metadata: { type: 'object', additionalProperties: true, nullable: true },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
          required: ['id', 'user', 'isActive', 'available', 'createdAt', 'updatedAt'],
        },
        CourierCreateRequest: {
          type: 'object',
          properties: {
            userId: { type: 'integer', format: 'int32' },
            name: { type: 'string', nullable: true, minLength: 1, maxLength: 255 },
            metadata: { type: 'object', additionalProperties: true, nullable: true },
          },
          required: ['userId'],
        },
        CourierUpdateRequest: {
          type: 'object',
          properties: {
            name: { type: 'string', nullable: true, minLength: 1, maxLength: 255 },
            metadata: { type: 'object', additionalProperties: true, nullable: true },
            available: {
              type: 'boolean',
              description: 'A courier may update this field on their own profile',
            },
            isOnline: {
              type: 'boolean',
              deprecated: true,
              description: 'Compatibility alias for available',
            },
          },
          minProperties: 1,
        },
        CourierListResponse: {
          type: 'object',
          properties: {
            data: {
              type: 'array',
              items: { $ref: '#/components/schemas/Courier' },
            },
            cursor: { type: 'integer', format: 'int32', nullable: true },
          },
          required: ['data'],
        },
        FavoriteCourier: {
          type: 'object',
          properties: {
            merchantId: { type: 'integer', format: 'int32' },
            courier: { $ref: '#/components/schemas/Courier' },
            favoritedAt: { type: 'string', format: 'date-time' },
          },
          required: ['merchantId', 'courier', 'favoritedAt'],
        },
        FavoriteCourierListResponse: {
          type: 'object',
          properties: {
            data: {
              type: 'array',
              items: { $ref: '#/components/schemas/FavoriteCourier' },
            },
            cursor: { type: 'integer', format: 'int32', nullable: true },
          },
          required: ['data', 'cursor'],
        },
        Merchant: {
          type: 'object',
          properties: {
            id: { type: 'integer', format: 'int32' },
            name: { type: 'string' },
            contactEmail: { type: 'string', format: 'email', nullable: true },
            deliveryCost: { type: 'number', minimum: 0 },
            isOpen: { type: 'boolean' },
            metadata: { type: 'object', additionalProperties: true, nullable: true },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
          required: [
            'id',
            'name',
            'deliveryCost',
            'isOpen',
            'autoConfirmOrders',
            'createdAt',
            'updatedAt',
          ],
        },
        MerchantCreateRequest: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 255 },
            contactEmail: { type: 'string', format: 'email', nullable: true },
            deliveryCost: { type: 'number', minimum: 0 },
            isOpen: { type: 'boolean' },
            autoConfirmOrders: { type: 'boolean', default: false },
            metadata: { type: 'object', additionalProperties: true, nullable: true },
          },
          required: ['name'],
        },
        MerchantUpdateRequest: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 255 },
            contactEmail: { type: 'string', format: 'email', nullable: true },
            deliveryCost: { type: 'number', minimum: 0 },
            isOpen: {
              type: 'boolean',
              description:
                'Canonical open/closed status. metadata.isOpen is also accepted for backwards compatibility.',
            },
            autoConfirmOrders: {
              type: 'boolean',
              description:
                'When enabled, catalog delivery orders use delayed automatic confirmation and assignment.',
            },
            metadata: { type: 'object', additionalProperties: true, nullable: true },
          },
          minProperties: 1,
        },
        MerchantListResponse: {
          type: 'object',
          properties: {
            data: {
              type: 'array',
              items: { $ref: '#/components/schemas/Merchant' },
            },
            cursor: { type: 'integer', format: 'int32', nullable: true },
          },
          required: ['data'],
        },
        InternalLookupRequest: {
          type: 'object',
          properties: {
            userIds: {
              type: 'array',
              items: { type: 'integer', format: 'int32' },
            },
            merchantIds: {
              type: 'array',
              items: { type: 'integer', format: 'int32' },
            },
            courierIds: {
              type: 'array',
              items: { type: 'integer', format: 'int32' },
            },
            allCouriers: {
              type: 'boolean',
              description:
                'Return operational couriers only: active COURIER users who are available and online',
            },
            operationalCouriersOnly: {
              type: 'boolean',
              description:
                'When resolving courierIds, require an active COURIER user, availability and live presence',
            },
            favoriteForMerchantId: {
              type: 'integer',
              format: 'int32',
              description: 'Annotate returned couriers with isFavorite for this merchant',
            },
          },
        },
        InternalLookupResponse: {
          type: 'object',
          properties: {
            users: {
              type: 'array',
              items: { $ref: '#/components/schemas/EntityReference' },
            },
            merchants: {
              type: 'array',
              items: { $ref: '#/components/schemas/MerchantReference' },
            },
            couriers: {
              type: 'array',
              items: { $ref: '#/components/schemas/CourierReference' },
            },
          },
          required: ['users', 'merchants', 'couriers'],
        },
        IntrospectRequest: {
          type: 'object',
          properties: {
            token: { type: 'string' },
          },
          required: ['token'],
        },
        IntrospectResponse: {
          type: 'object',
          properties: {
            active: { type: 'boolean' },
            sub: { type: 'integer', format: 'int32' },
            roles: {
              type: 'array',
              items: { type: 'string' },
            },
            perms: {
              type: 'array',
              items: { type: 'string' },
            },
            exp: { type: 'integer' },
            email: { type: 'string', format: 'email' },
            merchantId: { type: 'integer', format: 'int32', nullable: true },
            courierId: { type: 'integer', format: 'int32', nullable: true },
          },
          required: ['active'],
        },
      },
    },
    paths: {
      '/auth/register': {
        post: {
          summary: 'Register a new user',
          description:
            'Anonymous callers can only create CUSTOMER accounts. Sending `role` (other than CUSTOMER) or `merchantId` requires an admin bearer token.',
          tags: ['Auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RegisterRequest' },
              },
            },
          },
          responses: {
            '201': {
              description: 'User registered',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      user: { $ref: '#/components/schemas/User' },
                      tokens: { $ref: '#/components/schemas/TokenPair' },
                    },
                  },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/auth/login': {
        post: {
          summary: 'Authenticate a user',
          tags: ['Auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/LoginRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Login successful',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      user: { $ref: '#/components/schemas/User' },
                      tokens: { $ref: '#/components/schemas/TokenPair' },
                    },
                  },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/auth/google': {
        post: {
          summary: 'Sign in or sign up with Google',
          description:
            'Verifies a Google ID token. Links the Google identity to an existing account with the same verified email, or creates a CUSTOMER account. Returns 201 when the account was created.',
          tags: ['Auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/GoogleSignInRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Signed in to an existing account',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      user: { $ref: '#/components/schemas/User' },
                      tokens: { $ref: '#/components/schemas/TokenPair' },
                      isNewUser: { type: 'boolean', example: false },
                    },
                  },
                },
              },
            },
            '201': {
              description: 'Account created',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      user: { $ref: '#/components/schemas/User' },
                      tokens: { $ref: '#/components/schemas/TokenPair' },
                      isNewUser: { type: 'boolean', example: true },
                    },
                  },
                },
              },
            },
            '401': { description: 'Invalid or expired Google ID token' },
            '403': { description: 'Google email not verified or account disabled' },
            '409': { description: 'Email already linked to a different Google account' },
            '503': { description: 'Google sign-in not configured (GOOGLE_CLIENT_IDS)' },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/auth/refresh': {
        post: {
          summary: 'Refresh access token',
          tags: ['Auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RefreshRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Token refreshed',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      accessToken: { type: 'string' },
                      refreshToken: { type: 'string' },
                    },
                  },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/auth/logout': {
        post: {
          summary: 'Logout user and revoke refresh token',
          tags: ['Auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RefreshRequest' },
              },
            },
          },
          responses: {
            '204': {
              description: 'Logout successful',
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/auth/password/reset/request': {
        post: {
          summary: 'Request password reset',
          description:
            'Always answers 202. If the account exists, emails a 6-digit code (notify-svc, EMAIL_PROVIDER=smtp) and invalidates previous codes.',
          tags: ['Auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/PasswordResetRequest' },
              },
            },
          },
          responses: {
            '202': {
              description: 'Password reset requested',
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/auth/password/reset/confirm': {
        post: {
          summary: 'Confirm password reset',
          tags: ['Auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/PasswordResetConfirmRequest' },
              },
            },
          },
          responses: {
            '204': {
              description: 'Password reset confirmed',
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/auth/me': {
        get: {
          summary: 'Retrieve current user profile',
          tags: ['Auth'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'expand',
              in: 'query',
              required: false,
              schema: { type: 'string', example: 'merchant,courier' },
              description: 'Comma-separated relations to expand (merchant,courier)',
            },
          ],
          responses: {
            '200': {
              description: 'Profile retrieved',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/User' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
        patch: {
          summary: 'Update own profile (nickname, phone)',
          tags: ['Auth'],
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UpdateMeRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Profile updated',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/User' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
        delete: {
          summary: 'Delete own account',
          description:
            'Anonymizes personal data, disables the account, revokes all sessions and emits `auth.user.deleted`. Merchant, courier and admin accounts get 409 and must be removed by an administrator.',
          tags: ['Auth'],
          security: [{ bearerAuth: [] }],
          responses: {
            '204': { description: 'Account deleted' },
            '409': { description: 'Staff accounts cannot delete themselves' },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/account-deletion-requests': {
        get: {
          summary: 'List account deletion requests',
          description:
            'Requests sent from the public form at `/legal/eliminar-cuenta`, oldest first. Requires `auth.users:manage`.',
          tags: ['Account deletion'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'status',
              in: 'query',
              required: false,
              schema: {
                type: 'string',
                enum: ['PENDING', 'COMPLETED', 'REJECTED'],
                default: 'PENDING',
              },
            },
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
            },
          ],
          responses: {
            '200': { description: 'Deletion requests' },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/account-deletion-requests/{requestId}': {
        patch: {
          summary: 'Resolve an account deletion request',
          description:
            '`COMPLETED` erases the account (any role), revokes its sessions and emits `auth.user.deleted`; `REJECTED` only closes the request. Requires `auth.users:manage`.',
          tags: ['Account deletion'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'requestId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['status'],
                  properties: { status: { type: 'string', enum: ['COMPLETED', 'REJECTED'] } },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Request resolved' },
            '409': { description: 'The request was already resolved' },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/users': {
        get: {
          summary: 'List users',
          tags: ['Users'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'userId',
              in: 'query',
              required: false,
              schema: { type: 'integer', format: 'int32' },
            },
            {
              name: 'expand',
              in: 'query',
              required: false,
              schema: { type: 'string', example: 'merchant,courier' },
              description: 'Comma-separated relations to expand (merchant,courier)',
            },
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', format: 'int32', minimum: 1, maximum: 100 },
            },
            {
              name: 'cursor',
              in: 'query',
              required: false,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          responses: {
            '200': {
              description: 'Users listed',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      data: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/User' },
                      },
                      cursor: {
                        type: 'integer',
                        format: 'int32',
                        nullable: true,
                      },
                    },
                    required: ['data', 'cursor'],
                  },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/users/{userId}': {
        patch: {
          summary: 'Update a user',
          tags: ['Users'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'userId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
            {
              name: 'expand',
              in: 'query',
              required: false,
              schema: { type: 'string', example: 'merchant,courier' },
              description: 'Comma-separated relations to expand (merchant,courier)',
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UpdateUserRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'User updated',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/User' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
        delete: {
          summary: 'Deactivate a user',
          tags: ['Users'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'userId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          responses: {
            '204': {
              description: 'User deactivated',
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/users/{userId}/password': {
        patch: {
          summary: 'Update a user password',
          tags: ['Users'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'userId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UpdateUserPasswordRequest' },
              },
            },
          },
          responses: {
            '204': { description: 'Password updated and refresh tokens revoked' },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/users/{userId}/reactivate': {
        post: {
          summary: 'Reactivate a user',
          tags: ['Users'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'userId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          responses: {
            '204': {
              description: 'User reactivated',
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/roles': {
        get: {
          summary: 'List available roles',
          tags: ['Roles'],
          security: [{ bearerAuth: [] }],
          responses: {
            '200': {
              description: 'Roles listed',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      roles: {
                        type: 'array',
                        items: {
                          type: 'string',
                          enum: ['ADMIN', 'MERCHANT', 'COURIER', 'CUSTOMER'],
                        },
                      },
                    },
                  },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/roles/assign': {
        post: {
          summary: 'Assign a role to a user',
          tags: ['Roles'],
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RoleAssignmentRequest' },
              },
            },
          },
          responses: {
            '204': {
              description: 'Role assigned',
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
        delete: {
          summary: 'Remove a role from a user',
          tags: ['Roles'],
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RoleAssignmentRequest' },
              },
            },
          },
          responses: {
            '204': {
              description: 'Role removed',
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/merchants': {
        get: {
          summary: 'List merchants',
          description:
            'Works without a token for guests (rate limited); guests only get id, name, deliveryCost, isOpen and metadata.',
          tags: ['Merchants'],
          security: [{ bearerAuth: [] }, {}],
          parameters: [
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', format: 'int32', minimum: 1, maximum: 100 },
            },
            {
              name: 'cursor',
              in: 'query',
              schema: { type: 'integer', format: 'int32', minimum: 1 },
            },
          ],
          responses: {
            '200': {
              description: 'Merchants listed',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/MerchantListResponse' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
        post: {
          summary: 'Create a merchant',
          tags: ['Merchants'],
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/MerchantCreateRequest' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Merchant created',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Merchant' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/merchants/{merchantId}': {
        get: {
          summary: 'Retrieve a merchant',
          description:
            'Works without a token for guests (rate limited); guests only get id, name, deliveryCost, isOpen and metadata.',
          tags: ['Merchants'],
          security: [{ bearerAuth: [] }, {}],
          parameters: [
            {
              name: 'merchantId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          responses: {
            '200': {
              description: 'Merchant retrieved',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Merchant' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
        patch: {
          summary: 'Update a merchant',
          tags: ['Merchants'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'merchantId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/MerchantUpdateRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Merchant updated',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Merchant' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
        delete: {
          summary: 'Delete a merchant',
          tags: ['Merchants'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'merchantId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          responses: {
            '204': {
              description: 'Merchant deleted',
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/merchants/{merchantId}/favorite-couriers': {
        get: {
          summary: 'List the merchant favorite couriers',
          tags: ['Couriers'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'merchantId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', format: 'int32', minimum: 1, maximum: 100 },
            },
            {
              name: 'cursor',
              in: 'query',
              schema: { type: 'integer', format: 'int32', minimum: 1 },
            },
          ],
          responses: {
            '200': {
              description: 'Favorite couriers listed',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/FavoriteCourierListResponse' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/merchants/{merchantId}/favorite-couriers/{courierId}': {
        put: {
          summary: 'Mark a universal courier as a merchant favorite',
          tags: ['Couriers'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'merchantId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
            {
              name: 'courierId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          responses: {
            '200': {
              description: 'Favorite association created or already present',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/FavoriteCourier' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
        delete: {
          summary: 'Remove a courier from the merchant favorites',
          tags: ['Couriers'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'merchantId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
            {
              name: 'courierId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          responses: {
            '204': { description: 'Favorite association removed or already absent' },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/couriers': {
        get: {
          summary: 'List universal courier profiles',
          tags: ['Couriers'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', format: 'int32', minimum: 1, maximum: 100 },
            },
            {
              name: 'expand',
              in: 'query',
              required: false,
              schema: { type: 'string', example: 'user' },
              description: 'Comma-separated relations to expand (user)',
            },
            {
              name: 'cursor',
              in: 'query',
              schema: { type: 'integer', format: 'int32', minimum: 1 },
            },
          ],
          responses: {
            '200': {
              description: 'Couriers listed',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/CourierListResponse' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
        post: {
          summary: 'Create or update a courier profile',
          tags: ['Couriers'],
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CourierCreateRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Courier updated',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Courier' },
                },
              },
            },
            '201': {
              description: 'Courier created',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Courier' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/couriers/{courierId}': {
        get: {
          summary: 'Retrieve a courier profile',
          tags: ['Couriers'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'courierId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
            {
              name: 'expand',
              in: 'query',
              required: false,
              schema: { type: 'string', example: 'user' },
              description: 'Comma-separated relations to expand (user)',
            },
          ],
          responses: {
            '200': {
              description: 'Courier retrieved',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Courier' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
        patch: {
          summary: 'Update a courier profile or own availability',
          description:
            'Administrators may edit the full profile. Couriers may only update available/isOnline on their own profile.',
          tags: ['Couriers'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'courierId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CourierUpdateRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Courier updated',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Courier' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
        delete: {
          summary: 'Delete a courier profile',
          tags: ['Couriers'],
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'courierId',
              in: 'path',
              required: true,
              schema: { type: 'integer', format: 'int32' },
            },
          ],
          responses: {
            '204': {
              description: 'Courier deleted',
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/internal/lookup': {
        post: {
          summary: 'Lookup user, merchant, and courier references (internal)',
          tags: ['Internal'],
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/InternalLookupRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Lookup result',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/InternalLookupResponse' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
      '/introspect': {
        post: {
          summary: 'Introspect an access token',
          tags: ['Auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/IntrospectRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Introspection result',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/IntrospectResponse' },
                },
              },
            },
            default: {
              description: 'Error response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
    },
  };

  return applyRfc9457ToOpenApi(document);
};
