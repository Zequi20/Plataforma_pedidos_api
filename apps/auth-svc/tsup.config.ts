import { defineConfig } from 'tsup';

const prismaExternal = {
  name: 'prisma-external',
  setup(build) {
    build.onResolve({ filter: /^#prisma\/client/ }, args => ({
      path: args.path,
      external: true
    }));
  }
};

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node20',
  sourcemap: true,
  clean: true,
  dts: false,
  minify: false,
  skipNodeModulesBundle: true,
  bundle: true,
  external: ['dotenv-safe', 'dotenv'],
  esbuildPlugins: [prismaExternal],
  env: {
    NODE_ENV: 'production'
  }
});
