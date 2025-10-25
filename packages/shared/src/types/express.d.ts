import type { AuthenticatedUser } from '../rbac/roles';
import type { MetricsLabels } from '../http/metrics';

declare module 'express-serve-static-core' {
  interface Request {
    requestId?: string;
    user?: AuthenticatedUser;
  }

  interface Response {
    locals: {
      metricsLabels?: MetricsLabels;
      [key: string]: unknown;
    };
  }
}
