import type { OpenApiSchemaReferenceId } from './schema-converter.js';

export interface OpenApiContact {
  readonly name?: string;
  readonly url?: string;
  readonly email?: string;
}

export interface OpenApiLicense {
  readonly name: string;
  readonly url?: string;
}

export interface OpenApiInfo {
  readonly title: string;
  readonly version: string;
  readonly description?: string;
  readonly termsOfService?: string;
  readonly contact?: OpenApiContact;
  readonly license?: OpenApiLicense;
}

export interface OpenApiServer {
  readonly url: string;
  readonly description?: string;
}

export interface OpenApiTag {
  readonly name: string;
  readonly description?: string;
}

export interface OpenApiParameter {
  readonly name: string;
  readonly in: 'query' | 'header' | 'path' | 'cookie';
  readonly description?: string;
  readonly required?: boolean;
  readonly deprecated?: boolean;
  readonly schema?: any;
}

export interface OpenApiMediaType {
  readonly schema?: any;
  readonly example?: any;
  readonly examples?: Record<string, any>;
}

export interface OpenApiRequestBody {
  readonly description?: string;
  readonly content: Record<string, OpenApiMediaType>;
  readonly required?: boolean;
}

export interface OpenApiResponse {
  readonly description: string;
  readonly content?: Record<string, OpenApiMediaType>;
  readonly headers?: Record<string, any>;
}

export interface OpenApiOperation {
  readonly tags?: readonly string[];
  readonly summary?: string;
  readonly description?: string;
  readonly operationId?: string;
  readonly parameters?: readonly OpenApiParameter[];
  readonly requestBody?: OpenApiRequestBody;
  readonly responses: Record<string, OpenApiResponse>;
  readonly security?: readonly Record<string, readonly string[]>[];
}

export interface OpenApiPathItem {
  readonly summary?: string;
  readonly description?: string;
  readonly get?: OpenApiOperation;
  readonly post?: OpenApiOperation;
  readonly put?: OpenApiOperation;
  readonly delete?: OpenApiOperation;
  readonly patch?: OpenApiOperation;
  readonly options?: OpenApiOperation;
  readonly head?: OpenApiOperation;
  readonly trace?: OpenApiOperation;
}

export interface OpenApiDocument {
  readonly openapi: '3.1.0';
  readonly info: OpenApiInfo;
  readonly servers?: readonly OpenApiServer[];
  readonly paths: Record<string, OpenApiPathItem>;
  readonly components?: Record<string, any>;
  readonly tags?: readonly OpenApiTag[];
  readonly security?: readonly Record<string, readonly string[]>[];
}

export interface OpenApiOptions {
  /**
   * The document identifier name (defaults to 'v1').
   */
  readonly documentName?: string;
  /**
   * Shorthand title for the API document.
   */
  readonly title?: string;
  /**
   * Shorthand version for the API document.
   */
  readonly version?: string;
  /**
   * Shorthand description for the API document.
   */
  readonly description?: string;
  /**
   * Full OpenAPI info object.
   */
  readonly info?: Partial<OpenApiInfo>;
  /**
   * Configured servers. Defaults to `[{ url: '/' }]` if omitted.
   */
  readonly servers?: readonly OpenApiServer[];
  /** Optional bridges for external schemas such as Zod. Return undefined when an adapter does not recognize the schema. */
  readonly schemaAdapters?: readonly OpenApiSchemaAdapter[];
  /** Default security scheme name when endpoints require authorization (defaults to 'BearerAuth'). */
  readonly defaultSecurityScheme?: string;
  /** Pre-configured components (such as securitySchemes or schemas) to merge into the document. */
  readonly components?: Record<string, any>;
  /**
   * Chooses the `components.schemas` name for each `named()` schema. Return `null` to inline that schema
   * instead of referencing it, or `undefined` to keep its own name.
   */
  readonly schemaReferenceId?: OpenApiSchemaReferenceId;
  /** Global security requirements applied across the document. */
  readonly security?: readonly Record<string, readonly string[]>[];
}

/** Helpers handed to schema adapters while a document is generated. */
export interface OpenApiSchemaAdapterContext {
  /**
   * Emits `schema` once under `components.schemas[name]` and returns a `$ref` to it. Pass the source schema
   * as `owner` so registering it again returns the same reference; another owner with that name is an error.
   */
  registerSchema(name: string, schema: unknown, owner?: object): { $ref: string };
  /** Converts a nested schema with the configured adapters and built-in converter. */
  convert(schema: unknown): any;
}

export type OpenApiSchemaAdapter = (schema: unknown, context: OpenApiSchemaAdapterContext) => any | undefined;

export interface OpenApiPropertyDocs {
  readonly enum?: readonly (string | number)[];
  readonly example?: unknown;
  readonly schema?: Record<string, unknown>;
}

export interface OpenApiEndpointDocs {
  readonly requestBody?: {
    /** Dot paths address object fields; `[]` traverses array items. */
    readonly properties?: Readonly<Record<string, OpenApiPropertyDocs>>;
  };
}
