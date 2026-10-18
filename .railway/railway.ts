import { defineRailway, github, project, service } from 'railway/iac';

// Owns only the four API services. Postgres, Redis, their volumes and the merchant panel are not
// declared here, so this partial never changes or deletes them.
export const partial = 'api';

export default defineRailway(() => {
  const repo = github('Zequi20/Pedid2-api', { branch: 'main', checkSuites: false });

  // Every service builds the same Dockerfile; docker/service-command.sh picks the workspace from
  // RAILWAY_SERVICE_NAME and pins the PostgreSQL schema for migrate and start.
  const apiService = (name: string) =>
    service(name, {
      source: repo,
      build: { builder: 'DOCKERFILE', dockerfilePath: 'Dockerfile', buildEnvironment: 'V3' },
      preDeploy: ['sh ./docker/service-command.sh migrate'],
      start: 'sh ./docker/service-command.sh start',
      healthcheck: '/ready',
      healthcheckTimeout: 300,
      replicas: { ams: 1 },
    });

  return project('Pedidos', {
    variables: { managed: false },
    resources: [
      apiService('yapido-auth-svc'),
      apiService('yapido-products-svc'),
      apiService('yapido-orders-svc'),
      apiService('yapido-notify-svc'),
    ],
  });
});
