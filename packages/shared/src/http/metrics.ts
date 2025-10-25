import type { RequestHandler } from 'express';
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';

export type MetricsLabels = Record<string, string | number>;

export interface MetricsFeature {
  middleware: RequestHandler;
  endpoint: RequestHandler;
  register: Registry;
}

export const createHttpMetrics = (serviceName: string): MetricsFeature => {
  const register = new Registry();
  register.setDefaultLabels({
    service: serviceName
  });

  collectDefaultMetrics({ register, prefix: `${serviceName}_` });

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

  const middleware: RequestHandler = (req, res, next) => {
    const stopTimer = requestDuration.startTimer();

    res.on('finish', () => {
      const route =
        (res.locals.metricsLabels?.route as string | undefined) ??
        req.route?.path ??
        req.path ??
        'unknown';

      const labels = {
        method: req.method,
        route,
        status_code: res.statusCode.toString()
      };

      requestCounter.inc(labels);
      stopTimer(labels);
    });

    next();
  };

  const endpoint: RequestHandler = async (_req, res) => {
    res.setHeader('Content-Type', register.contentType);
    res.send(await register.metrics());
  };

  return {
    middleware,
    endpoint,
    register
  };
};
