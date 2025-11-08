import { cp, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targetDir = path.resolve(serviceRoot, '.prisma', 'orders-client');
const targetNodeModules = path.join(targetDir, 'node_modules');

const resolveSourcePaths = () => {
  const clientEntry = require.resolve('@prisma/client');
  const clientDir = path.dirname(clientEntry);
  const sourceNodeModules = path.resolve(clientDir, '..', '..');

  return {
    clientDir: path.join(sourceNodeModules, '@prisma', 'client'),
    prismaDir: path.join(sourceNodeModules, '.prisma')
  };
};

const copyRecursive = async (source, destination) => {
  await cp(source, destination, { recursive: true });
};

const ensureExists = async (dir, label) => {
  try {
    await stat(dir);
  } catch (error) {
    throw new Error(`Missing ${label} at ${dir}. Run "pnpm install" and "prisma generate" first.`);
  }
};

const main = async () => {
  const { clientDir, prismaDir } = resolveSourcePaths();
  await ensureExists(clientDir, '@prisma/client');
  await ensureExists(prismaDir, '.prisma');

  await rm(targetDir, { recursive: true, force: true });
  await mkdir(targetDir, { recursive: true });

  await copyRecursive(clientDir, targetDir);

  await mkdir(targetNodeModules, { recursive: true });
  await copyRecursive(prismaDir, path.join(targetNodeModules, '.prisma'));

  console.log(
    `[sync-prisma-client] Copied Prisma Client to ${path.relative(serviceRoot, targetDir)}`
  );
};

main().catch(error => {
  console.error('[sync-prisma-client] Failed to copy Prisma Client', error);
  process.exit(1);
});
