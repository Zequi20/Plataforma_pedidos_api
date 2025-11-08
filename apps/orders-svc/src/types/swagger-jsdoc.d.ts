interface SwaggerDefinitionOptions {
  definition: Record<string, unknown>;
  apis?: string[];
  failOnErrors?: boolean;
}

type SwaggerDocument = Record<string, unknown>;

declare module 'swagger-jsdoc' {
  export default function swaggerJsdoc(options: SwaggerDefinitionOptions): SwaggerDocument;
}
