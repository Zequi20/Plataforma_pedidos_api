import swaggerJsdoc from 'swagger-jsdoc';

import { env } from './env';

export const buildOpenApiSpecification = () =>
  swaggerJsdoc({
    definition: {
      openapi: '3.1.0',
      info: {
        title: 'Auth Service API',
        version: '1.0.0',
        description: 'Authentication, authorization, and RBAC management for ApiPedidos'
      },
      servers: [
        {
          url: `http://localhost:${env.PORT}/api/v1`,
          description: 'Local development'
        }
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT'
          }
        },
        schemas: {
          Problem: {
            type: 'object',
            properties: {
              type: { type: 'string' },
              title: { type: 'string' },
              status: { type: 'integer' },
              detail: { type: 'string' },
              instance: { type: 'string' }
            }
          },
          User: {
            type: 'object',
            properties: {
              id: { type: 'string', format: 'uuid' },
              email: { type: 'string', format: 'email' },
              phone: { type: 'string', nullable: true },
              isActive: { type: 'boolean' },
              roles: {
                type: 'array',
                items: {
                  type: 'string',
                  enum: ['ADMIN', 'MERCHANT', 'COURIER', 'CUSTOMER']
                }
              },
              permissions: {
                type: 'array',
                items: { type: 'string' }
              }
            },
            required: ['id', 'email', 'isActive', 'roles', 'permissions']
          },
          TokenPair: {
            type: 'object',
            properties: {
              accessToken: { type: 'string' },
              refreshToken: { type: 'string' }
            },
            required: ['accessToken', 'refreshToken']
          },
          RegisterRequest: {
            type: 'object',
            properties: {
              email: { type: 'string', format: 'email' },
              password: { type: 'string', minLength: 8 },
              phone: { type: 'string' },
              role: {
                type: 'string',
                enum: ['ADMIN', 'MERCHANT', 'COURIER', 'CUSTOMER']
              }
            },
            required: ['email', 'password']
          },
          LoginRequest: {
            type: 'object',
            properties: {
              email: { type: 'string', format: 'email' },
              password: { type: 'string', minLength: 8 }
            },
            required: ['email', 'password']
          },
          RefreshRequest: {
            type: 'object',
            properties: {
              refreshToken: { type: 'string' }
            },
            required: ['refreshToken']
          },
          PasswordResetRequest: {
            type: 'object',
            properties: {
              email: { type: 'string', format: 'email' }
            },
            required: ['email']
          },
          PasswordResetConfirmRequest: {
            type: 'object',
            properties: {
              token: { type: 'string' },
              newPassword: { type: 'string', minLength: 8 }
            },
            required: ['token', 'newPassword']
          },
          RoleAssignmentRequest: {
            type: 'object',
            properties: {
              userId: { type: 'string', format: 'uuid' },
              role: {
                type: 'string',
                enum: ['ADMIN', 'MERCHANT', 'COURIER', 'CUSTOMER']
              }
            },
            required: ['userId', 'role']
          },
          IntrospectRequest: {
            type: 'object',
            properties: {
              token: { type: 'string' }
            },
            required: ['token']
          },
          IntrospectResponse: {
            type: 'object',
            properties: {
              active: { type: 'boolean' },
              sub: { type: 'string' },
              roles: {
                type: 'array',
                items: { type: 'string' }
              },
              perms: {
                type: 'array',
                items: { type: 'string' }
              },
              exp: { type: 'integer' },
              email: { type: 'string', format: 'email' }
            },
            required: ['active']
          }
        }
      },
      paths: {
        '/auth/register': {
          post: {
            summary: 'Register a new user',
            tags: ['Auth'],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/RegisterRequest' }
                }
              }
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
                        tokens: { $ref: '#/components/schemas/TokenPair' }
                      }
                    }
                  }
                }
              },
              default: {
                description: 'Error response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Problem' }
                  }
                }
              }
            }
          }
        },
        '/auth/login': {
          post: {
            summary: 'Authenticate a user',
            tags: ['Auth'],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/LoginRequest' }
                }
              }
            },
            responses: {
              '200': {
                description: 'Authenticated user',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        user: { $ref: '#/components/schemas/User' },
                        tokens: { $ref: '#/components/schemas/TokenPair' }
                      }
                    }
                  }
                }
              },
              default: {
                description: 'Error response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Problem' }
                  }
                }
              }
            }
          }
        },
        '/auth/refresh': {
          post: {
            summary: 'Refresh an access token',
            tags: ['Auth'],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/RefreshRequest' }
                }
              }
            },
            responses: {
              '200': {
                description: 'New token pair',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/TokenPair' }
                  }
                }
              },
              default: {
                description: 'Error response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Problem' }
                  }
                }
              }
            }
          }
        },
        '/auth/logout': {
          post: {
            summary: 'Revoke a refresh token',
            tags: ['Auth'],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/RefreshRequest' }
                }
              }
            },
            responses: {
              '204': { description: 'Logged out' },
              default: {
                description: 'Error response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Problem' }
                  }
                }
              }
            }
          }
        },
        '/auth/password/reset/request': {
          post: {
            summary: 'Request a password reset token',
            tags: ['Password Reset'],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/PasswordResetRequest' }
                }
              }
            },
            responses: {
              '202': {
                description: 'Reset accepted',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        status: { type: 'string' }
                      }
                    }
                  }
                }
              },
              default: {
                description: 'Error response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Problem' }
                  }
                }
              }
            }
          }
        },
        '/auth/password/reset/confirm': {
          post: {
            summary: 'Confirm password reset',
            tags: ['Password Reset'],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/PasswordResetConfirmRequest' }
                }
              }
            },
            responses: {
              '204': { description: 'Password updated' },
              default: {
                description: 'Error response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Problem' }
                  }
                }
              }
            }
          }
        },
        '/auth/me': {
          get: {
            summary: 'Get current user profile',
            tags: ['Auth'],
            security: [{ bearerAuth: [] }],
            responses: {
              '200': {
                description: 'Authenticated user profile',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/User' }
                  }
                }
              },
              default: {
                description: 'Error response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Problem' }
                  }
                }
              }
            }
          }
        },
        '/roles': {
          get: {
            summary: 'List available roles',
            tags: ['Roles'],
            security: [{ bearerAuth: [] }],
            responses: {
              '200': {
                description: 'Role collection',
                content: {
                  'application/json': {
                    schema: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          id: { type: 'string', format: 'uuid' },
                          name: {
                            type: 'string',
                            enum: ['ADMIN', 'MERCHANT', 'COURIER', 'CUSTOMER']
                          },
                          createdAt: { type: 'string', format: 'date-time' },
                          updatedAt: { type: 'string', format: 'date-time' }
                        }
                      }
                    }
                  }
                }
              },
              default: {
                description: 'Error response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Problem' }
                  }
                }
              }
            }
          }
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
                  schema: { $ref: '#/components/schemas/RoleAssignmentRequest' }
                }
              }
            },
            responses: {
              '200': {
                description: 'Role assigned',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        user: { $ref: '#/components/schemas/User' },
                        changed: { type: 'boolean' }
                      }
                    }
                  }
                }
              },
              default: {
                description: 'Error response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Problem' }
                  }
                }
              }
            }
          },
          delete: {
            summary: 'Remove a role from a user',
            tags: ['Roles'],
            security: [{ bearerAuth: [] }],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/RoleAssignmentRequest' }
                }
              }
            },
            responses: {
              '200': {
                description: 'Role removed',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        user: { $ref: '#/components/schemas/User' },
                        changed: { type: 'boolean' }
                      }
                    }
                  }
                }
              },
              default: {
                description: 'Error response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Problem' }
                  }
                }
              }
            }
          }
        },
        '/introspect': {
          post: {
            summary: 'Validate and introspect an access token',
            tags: ['Auth'],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/IntrospectRequest' }
                }
              }
            },
            responses: {
              '200': {
                description: 'Token introspection result',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/IntrospectResponse' }
                  }
                }
              },
              default: {
                description: 'Error response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Problem' }
                  }
                }
              }
            }
          }
        }
      }
    },
    apis: []
  });
