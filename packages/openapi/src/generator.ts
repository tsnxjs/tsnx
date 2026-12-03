import { WebApplication, isStandardSchema, unwrapSchemaReference } from '@tsnx/web';
import {
  OpenApiDocument,
  OpenApiInfo,
  OpenApiOperation,
  OpenApiParameter,
  OpenApiPathItem,
  OpenApiOptions,
  OpenApiEndpointDocs,
  OpenApiResponse,
  OpenApiSchemaAdapterContext,
} from './types.js';
import {
  OpenApiSchemaRegistry,
  PROBLEM_DETAILS_SCHEMA,
  PROBLEM_DETAILS_SCHEMA_NAME,
  convertSchemaFieldToJsonSchema,
  convertToJsonSchema,
} from './schema-converter.js';
import { isOptional } from '@tsnx/web';

const STATUS_CODE_DESCRIPTIONS: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  304: 'Not Modified',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Entity',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
};

/**
 * Transforms an Express/TSNX pattern with :param segments to an OpenAPI {param} pattern.
 * e.g. /users/:userId/posts/:postId -> /users/{userId}/posts/{postId}
 */
export function convertPathPattern(pattern: string): string {
  return pattern.replace(/:([a-zA-Z0-9_]+)/g, '{$1}');
}

/**
 * Generates an OpenAPI 3.1 Document from the registered endpoints of a WebApplication.
 */
export function generateOpenApiDocument(
  app: WebApplication,
  options: OpenApiOptions = {},
): OpenApiDocument {
  const info: OpenApiInfo = {
    title: options.info?.title ?? options.title ?? 'TSNX API',
    version: options.info?.version ?? options.version ?? '1.0.0',
    description: options.info?.description ?? options.description,
    termsOfService: options.info?.termsOfService,
    contact: options.info?.contact,
    license: options.info?.license,
  };

  const servers = options.servers ?? [{ url: '/' }];
  const paths: Record<string, Record<string, OpenApiOperation>> = {};
  const tagsSet = new Set<string>();
  const defaultSchemeName = options.defaultSecurityScheme ?? 'BearerAuth';
  let hasProtectedEndpoints = false;
  const components: Record<string, any> = options.components ? structuredClone(options.components) : {};
  const registry = new OpenApiSchemaRegistry({
    existing: components.schemas,
    referenceId: options.schemaReferenceId,
  });
  const adapterContext: OpenApiSchemaAdapterContext = {
    registerSchema: (name, schema, owner) => registry.register(name, schema, owner),
    convert: (schema) => convertSchema(schema, options, registry, adapterContext),
  };
  const convert = (schema: unknown): any => convertSchema(schema, options, registry, adapterContext);
  const problemDetailsSchema = (): any =>
    registry.register(PROBLEM_DETAILS_SCHEMA_NAME, structuredClone(PROBLEM_DETAILS_SCHEMA), PROBLEM_DETAILS_SCHEMA);

  for (const endpoint of app.endpoints) {
    // Skip self-documentation endpoints if registered
    if (
      endpoint.pattern === '/openapi/v1.json' ||
      endpoint.pattern.startsWith('/scalar') ||
      endpoint.pattern.startsWith('/swagger')
    ) {
      continue;
    }

    const openApiPath = convertPathPattern(endpoint.pattern);
    const method = endpoint.method.toLowerCase();

    // Extract path param names in OpenAPI format {param}
    const pathParamMatches = Array.from(openApiPath.matchAll(/\{([a-zA-Z0-9_]+)\}/g)).map(
      (m) => m[1],
    );

    const parameters: OpenApiParameter[] = [];
    const documentedPathParams = new Set<string>();

    let requestBody: any = undefined;

    // Inspect argument descriptors
    for (const descriptor of endpoint.descriptors) {
      if (descriptor.source === 'route' && descriptor.schema) {
        const routeInput = unwrapSchemaReference<any>(descriptor.schema);
        const routeSchema = isStandardSchema(routeInput) ? convert(routeInput) : undefined;
        const fields = routeSchema?.properties ?? routeInput.schema ?? routeInput;
        for (const [key, field] of Object.entries(fields)) {
          parameters.push({
            name: key,
            in: 'path',
            required: true,
            schema: routeSchema ? field : convertSchemaFieldToJsonSchema(field, registry),
          });
          documentedPathParams.add(key);
        }
      } else if (descriptor.source === 'query' && descriptor.schema) {
        const queryInput = unwrapSchemaReference<any>(descriptor.schema);
        const querySchema = isStandardSchema(queryInput) ? convert(queryInput) : undefined;
        const fields = querySchema?.properties ?? queryInput.schema ?? queryInput;
        const required = new Set<string>(querySchema?.required ?? []);
        for (const [key, field] of Object.entries(fields)) {
          parameters.push({
            name: key,
            in: 'query',
            required: querySchema ? required.has(key) : !isOptional(unwrapSchemaReference(field)),
            schema: querySchema ? field : convertSchemaFieldToJsonSchema(field, registry),
          });
        }
      } else if (descriptor.source === 'header' && descriptor.name) {
        // Explicit constraint: header(name) descriptor without typed schema defaults to string schema
        parameters.push({
          name: descriptor.name,
          in: 'header',
          required: false,
          schema: descriptor.schema ? convert(descriptor.schema) : { type: 'string' },
        });
      } else if (descriptor.source === 'body' && descriptor.schema) {
        requestBody = {
          required: true,
          content: {
            'application/json': {
              schema: convert(descriptor.schema),
            },
          },
        };
      }
    }

    // Ensure all URL path parameters present in the route pattern are documented
    for (const paramName of pathParamMatches) {
      if (!documentedPathParams.has(paramName)) {
        parameters.push({
          name: paramName,
          in: 'path',
          required: true,
          schema: { type: 'string' },
        });
        documentedPathParams.add(paramName);
      }
    }

    // Build responses from produces metadata
    const producesList = endpoint.metadata.getProduces();
    const responses: Record<string, OpenApiResponse> = {};

    if (producesList.length === 0) {
      responses['200'] = { description: 'OK' };
    } else {
      for (const item of producesList) {
        const code = String(item.statusCode);
        const description =
          STATUS_CODE_DESCRIPTIONS[item.statusCode] || `Response for status ${code}`;

        if (!responses[code]) {
          responses[code] = {
            description,
            content: {},
          };
        }

        const resObj = responses[code];
        let contentMap = resObj.content as Record<string, any> | undefined;
        if (!contentMap) {
          contentMap = {};
          (resObj as any).content = contentMap;
        }

        if (item.kind === 'produces') {
          if (item.schema) {
            contentMap[item.contentType] = {
              schema: convert(item.schema),
            };
          } else {
            contentMap[item.contentType] = {};
          }
        } else if (item.kind === 'produces_problem') {
          contentMap[item.contentType] = {
            schema: problemDetailsSchema(),
          };
        }
      }
    }

    // Tags
    const tags = endpoint.metadata.getTags();
    for (const tag of tags) {
      tagsSet.add(tag);
    }

    // Inspect authorization metadata
    const isAnonymous = Boolean(endpoint.metadata.getCustom?.('tsnx.auth.allow_anonymous'));
    const authorizeMeta = endpoint.metadata.getCustom?.('tsnx.auth.authorize') as
      | { readonly policyName?: string; readonly schemes?: readonly string[] }
      | undefined;
    const isProtected = Boolean(authorizeMeta) && !isAnonymous;

    let security: Record<string, string[]>[] | undefined = undefined;
    if (isProtected) {
      hasProtectedEndpoints = true;
      const schemes: readonly string[] = authorizeMeta?.schemes?.length
        ? authorizeMeta.schemes
        : [defaultSchemeName];
      security = schemes.map((s) => ({ [s]: [] }));

      if (!responses['401']) {
        responses['401'] = {
          description: 'Unauthorized',
          content: {
            'application/problem+json': {
              schema: problemDetailsSchema(),
            },
          },
        };
      }
      if (!responses['403']) {
        responses['403'] = {
          description: 'Forbidden',
          content: {
            'application/problem+json': {
              schema: problemDetailsSchema(),
            },
          },
        };
      }
    } else if (isAnonymous && authorizeMeta) {
      security = [];
    }

    // Build operation
    const operation: OpenApiOperation = {
      summary: endpoint.metadata.getSummary(),
      description: endpoint.metadata.getDescription(),
      operationId: endpoint.builder?.getName(),
      tags: tags.length > 0 ? tags : undefined,
      parameters: parameters.length > 0 ? parameters : undefined,
      requestBody,
      responses,
      security,
    };

    const requestBodySchema = requestBody?.content?.['application/json']?.schema;
    if (requestBodySchema) {
      requestBody.content['application/json'].schema =
        applyRequestBodyDocs(endpoint.metadata, structuredClone(requestBodySchema), registry);
    }

    if (!paths[openApiPath]) {
      paths[openApiPath] = {};
    }
    paths[openApiPath][method] = operation;
  }

  if (hasProtectedEndpoints) {
    if (!components.securitySchemes) {
      components.securitySchemes = {};
    }
    if (!components.securitySchemes[defaultSchemeName]) {
      components.securitySchemes[defaultSchemeName] = {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'JWT Authorization header using the Bearer scheme.',
      };
    }
  }

  const generatedSchemaNames = Object.keys(registry.schemas).sort();
  if (generatedSchemaNames.length > 0) {
    const generated = Object.fromEntries(generatedSchemaNames.map((name) => [name, registry.schemas[name]]));
    components.schemas = { ...generated, ...(components.schemas ?? {}) };
  }

  const documentTags =
    tagsSet.size > 0 ? Array.from(tagsSet).map((name) => ({ name })) : undefined;

  return {
    openapi: '3.1.0',
    info,
    servers,
    paths: paths as Record<string, OpenApiPathItem>,
    components: Object.keys(components).length > 0 ? components : undefined,
    security: options.security,
    tags: documentTags,
  };
}

function applyRequestBodyDocs(metadata: any, schema: any, registry: OpenApiSchemaRegistry): any {
  if (!schema) return schema;
  const docs = metadata.getCustom('openApi.docs') as OpenApiEndpointDocs | undefined;
  const properties = docs?.requestBody?.properties ?? {};
  const legacyEnums = metadata.getCustom('openApi.enums') as Record<string, readonly (string | number)[]> | undefined;
  const legacyExamples = metadata.getCustom('openApi.examples') as Record<string, unknown> | undefined;
  const legacyOverrides = metadata.getCustom('openApi.schemaOverrides') as Record<string, Record<string, unknown>> | undefined;
  const hasDocs = [properties, legacyEnums, legacyExamples, legacyOverrides]
    .some((entries) => entries && Object.keys(entries).length > 0);
  if (!hasDocs) return schema;

  // Documentation is endpoint-specific: copy referenced components into this operation along each
  // documented path instead of changing the shared component.
  const root = { schema };
  const resolve = (path: string) => resolveSchemaProperty(root, path, registry);

  for (const [path, values] of Object.entries(legacyEnums ?? {})) {
    const target = resolve(path);
    if (target) target.value.enum = [...values];
  }
  for (const [path, example] of Object.entries(legacyExamples ?? {})) {
    const target = resolve(path);
    if (target) target.value.example = example;
  }
  for (const [path, override] of Object.entries(legacyOverrides ?? {})) {
    const target = resolve(path);
    if (target) target.parent.properties[target.key] = override;
  }

  for (const [path, propertyDocs] of Object.entries(properties)) {
    const target = resolve(path);
    if (!target) continue;
    if (propertyDocs.schema) target.parent.properties[target.key] = propertyDocs.schema;
    else {
      if (propertyDocs.enum) target.value.enum = [...propertyDocs.enum];
      if ('example' in propertyDocs) target.value.example = propertyDocs.example;
    }
  }
  return root.schema;
}

/** Replaces a `$ref` at `container[key]` with a local copy of the referenced schema and returns it. */
function inlineReference(container: any, key: string | number, registry: OpenApiSchemaRegistry): any {
  let node = container?.[key];
  for (let depth = 0; node && typeof node.$ref === 'string' && depth < 32; depth++) {
    const target = registry.resolve(node.$ref);
    if (!target) break;
    const { $ref: _ref, ...siblings } = node;
    node = { ...structuredClone(target), ...siblings };
    container[key] = node;
  }
  return node;
}

function resolveSchemaProperty(
  root: { schema: any }, path: string, registry: OpenApiSchemaRegistry,
): { parent: any; key: string; value: any } | undefined {
  const tokens = path.match(/[^.[\]]+|\[\d*\]/g) ?? [];
  if (!tokens.length) return undefined;
  let current = inlineReference(root, 'schema', registry);
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.startsWith('[')) {
      current = findArrayItems(current, registry);
      if (!current) return undefined;
      continue;
    }
    const property = findSchemaProperty(current, token, registry);
    if (!property) return undefined;
    if (index === tokens.length - 1) return property;
    current = property.value;
  }
  return undefined;
}

/** Follows `items`, looking through `anyOf`/`oneOf` (such as a nullable array) and inlining `$ref`s on the way. */
function findArrayItems(schema: any, registry: OpenApiSchemaRegistry): any {
  if (schema?.items) return inlineReference(schema, 'items', registry);
  for (const keyword of ['anyOf', 'oneOf'] as const) {
    const variants = schema?.[keyword] as any[] | undefined;
    if (!variants) continue;
    for (let index = 0; index < variants.length; index++) {
      const candidate = peek(variants[index], registry);
      if (!candidate?.items && !candidate?.anyOf && !candidate?.oneOf) continue;
      const items = findArrayItems(inlineReference(variants, index, registry), registry);
      if (items) return items;
    }
  }
  return undefined;
}

function findSchemaProperty(schema: any, key: string, registry: OpenApiSchemaRegistry): { parent: any; key: string; value: any } | undefined {
  if (schema?.properties?.[key]) {
    return { parent: schema, key, value: inlineReference(schema.properties, key, registry) };
  }
  for (const keyword of ['oneOf', 'anyOf'] as const) {
    const variants = schema?.[keyword] as any[] | undefined;
    if (!variants) continue;
    for (let index = 0; index < variants.length; index++) {
      const candidate = peek(variants[index], registry);
      if (!candidate?.properties?.[key] && !candidate?.oneOf && !candidate?.anyOf) continue;
      const property = findSchemaProperty(inlineReference(variants, index, registry), key, registry);
      if (property) return property;
    }
  }
  return undefined;
}

/** Reads a schema through a `$ref` without copying it. */
function peek(schema: any, registry: OpenApiSchemaRegistry): any {
  return typeof schema?.$ref === 'string' ? registry.resolve(schema.$ref) : schema;
}

function convertSchema(
  schema: unknown, options: OpenApiOptions, registry: OpenApiSchemaRegistry, context: OpenApiSchemaAdapterContext,
): any {
  for (const adapter of options.schemaAdapters ?? []) {
    const converted = adapter(schema, context);
    if (converted !== undefined) return converted;
  }
  return convertToJsonSchema(schema, registry);
}
