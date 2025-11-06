import type { AuthenticatedUser } from '@apipedidos/shared';

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthenticatedUser;
  }
}
