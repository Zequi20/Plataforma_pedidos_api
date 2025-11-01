declare module 'dotenv-safe' {
  import type { DotenvConfigOptions } from 'dotenv';

  export interface DotenvSafeOptions extends DotenvConfigOptions {
    example?: string;
    allowEmptyValues?: boolean;
  }

  export function config(options?: DotenvSafeOptions): void;
}

declare module 'swagger-jsdoc' {
  import type { OpenAPIV3 } from 'openapi-types';

  export interface SwaggerJsDocOptions {
    definition: OpenAPIV3.Document;
    apis: string[];
  }

  export default function swaggerJsdoc(options: SwaggerJsDocOptions): OpenAPIV3.Document;
}
