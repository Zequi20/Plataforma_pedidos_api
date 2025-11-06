import type { OpenAPIV3, OpenAPIV3_1 } from 'openapi-types';

interface SwaggerDefinitionOptions {
  definition: OpenAPIV3.Document | OpenAPIV3_1.Document;
  apis?: string[];
  failOnErrors?: boolean;
}

type SwaggerDocument = OpenAPIV3.Document | OpenAPIV3_1.Document;

declare module 'swagger-jsdoc' {
  export default function swaggerJsdoc(options: SwaggerDefinitionOptions): SwaggerDocument;
}
