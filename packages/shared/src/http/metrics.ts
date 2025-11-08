import type { Request, RequestHandler, Response } from 'express';
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';

export type MetricsLabels = Record<string, string | number>;

export interface MetricsFeature {
  middleware: RequestHandler;
  endpoint: RequestHandler;
  register: Registry;
}

const sanitizeMetricPrefix = (name: string): string => {
  const cleaned = name.replace(/[^a-zA-Z0-9_]/g, '_');
  if (/^[a-zA-Z_]/.test(cleaned)) {
    return cleaned;
  }

  return `svc_${cleaned}`;
};

export const createHttpMetrics = (serviceName: string): MetricsFeature => {
  const register = new Registry();
  register.setDefaultLabels({
    service: serviceName
  });

  const prefix = `${sanitizeMetricPrefix(serviceName)}_`;
  collectDefaultMetrics({ register, prefix });

  const requestCounter = new Counter({
    name: 'http_requests_total',
    help: 'Total number of HTTP requests',
    labelNames: ['method', 'route', 'status_code'],
    registers: [register]
  });

  const requestDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Duration of HTTP requests in seconds',
    labelNames: ['method', 'route', 'status_code'],
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5],
    registers: [register]
  });

  const extractRouteFromRequest = (req: Request): string | undefined => {
    const candidate = (req as { route?: unknown }).route;

    if (typeof candidate !== 'object' || candidate === null) {
      return undefined;
    }

    const routeLike = candidate as { path?: unknown };
    return typeof routeLike.path === 'string' ? routeLike.path : undefined;
  };

  const extractRouteFromLocals = (locals: unknown): string | undefined => {
    if (typeof locals !== 'object' || locals === null) {
      return undefined;
    }

    const container = locals as { metricsLabels?: unknown };
    const metricsLabels = container.metricsLabels;

    if (typeof metricsLabels !== 'object' || metricsLabels === null) {
      return undefined;
    }

    const routeMatch = metricsLabels as { route?: unknown };
    return typeof routeMatch.route === 'string' ? routeMatch.route : undefined;
  };

  interface CollectedLabels {
    method: string;
    route: string;
    status_code: string;
  }

  const middleware: RequestHandler = (req, res, next) => {
    const stopTimer = requestDuration.startTimer();

    res.on('finish', () => {
      const localizedRoute = extractRouteFromLocals(res.locals);
      const matchedRoute = extractRouteFromRequest(req);
      const route =
        localizedRoute ??
        matchedRoute ??
        req.path ??
        'unknown';

      const labels: CollectedLabels = {
        method: req.method,
        route,
        status_code: res.statusCode.toString()
      };

      requestCounter.inc(labels);
      stopTimer(labels);
    });

    next();
  };

  const serveMetrics = async (_req: Request, res: Response): Promise<void> => {
    res.setHeader('Content-Type', register.contentType);
    const metrics = await register.metrics();
    res.send(metrics);
  };

  const endpoint: RequestHandler = (req, res, next) => {
    void serveMetrics(req, res).catch(error => {
      if (typeof next === 'function') {
        next(error);
        return;
      }

      // Re-throw so unhandled rejections surface during tests.
      throw error;
    });
  };

  return {
    middleware,
    endpoint,
    register
  };
};
