import type { DotenvConfigOptions } from 'dotenv';

declare module 'dotenv-safe' {
  interface DotenvSafeConfigOptions extends DotenvConfigOptions {
    allowEmptyValues?: boolean;
    example?: string;
    sample?: string;
  }

  export function config(options?: DotenvSafeConfigOptions): void;
}
