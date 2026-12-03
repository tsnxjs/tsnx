import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  WebApplication,
  Results,
  body,
  query,
  route,
  header,
  service,
  context,
  createToken,
  optional,
  nullable,
  array,
  discriminatedUnion,
  enumeration,
  integer,
  isoDate,
  lazy,
  literal,
  named,
  rawJsonSchema,
  union,
  type SchemaField,
} from '@tsnx/web';
import {
  addOpenApi,
  mapOpenApi,
  generateOpenApiDocument,
  convertToJsonSchema,
  OpenApiSchemaRegistry,
  PROBLEM_DETAILS_SCHEMA,
} from '../index.js';

describe('Milestone 06: @tsnx/openapi Document Generation', () => {
  let app: WebApplication | undefined;

  afterEach(async () => {
    if (app) {
      await app.stop();
      app = undefined;
    }
  });

  test('Schema converter converts primitives, modifiers, and nested schemas', () => {
    assert.deepStrictEqual(convertToJsonSchema(String), { type: 'string' });
    assert.deepStrictEqual(convertToJsonSchema(Number), { type: 'number' });
    assert.deepStrictEqual(convertToJsonSchema(Boolean), { type: 'boolean' });
    assert.deepStrictEqual(convertToJsonSchema(isoDate()), { type: 'string', format: 'date-time' });

    // Nullable primitive
    assert.deepStrictEqual(convertToJsonSchema(nullable(String)), {
      type: ['string', 'null'],
    });

    // Array of numbers
    assert.deepStrictEqual(convertToJsonSchema(array(Number)), {
      type: 'array',
      items: { type: 'number' },
    });

    // Nullable array of strings
    assert.deepStrictEqual(convertToJsonSchema(nullable(array(String))), {
      type: ['array', 'null'],
      items: { type: 'string' },
    });

    // Object schema with optional and required properties
    const AddressSchema = {
      street: String,
      unit: optional(String),
      zipCode: Number,
    };

    const UserSchema = {
      name: String,
      email: optional(String),
      address: AddressSchema,
      tags: array(String),
    };

    const converted = convertToJsonSchema(UserSchema);
    assert.strictEqual(converted.type, 'object');
    assert.deepStrictEqual(converted.required, ['name', 'address', 'tags']);
    assert.deepStrictEqual(converted.properties.name, { type: 'string' });
    assert.deepStrictEqual(converted.properties.email, { type: 'string' });
    assert.deepStrictEqual(converted.properties.tags, {
      type: 'array',
      items: { type: 'string' },
    });
    assert.strictEqual(converted.properties.address.type, 'object');
    assert.deepStrictEqual(converted.properties.address.required, ['street', 'zipCode']);
  });

  test('array item binding schema with a type field is not mistaken for raw JSON Schema', () => {
    assert.deepStrictEqual(convertToJsonSchema(array({ type: String, enabled: Boolean })), {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string' },
          enabled: { type: 'boolean' },
        },
        required: ['type', 'enabled'],
        additionalProperties: false,
      },
    });
  });

  test('Schema converter emits structural descriptor schemas', () => {
    enum Status {
      Draft = 'draft',
      Active = 'active',
    }

    const schema = {
      status: enumeration(Status),
      method: literal('COD'),
      name: String,
      quantity: integer(),
      tags: array(String),
    };
    assert.deepStrictEqual(convertToJsonSchema(schema), {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['draft', 'active'] },
        method: { type: 'string', const: 'COD' },
        name: { type: 'string' },
        quantity: { type: 'integer' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['status', 'method', 'name', 'quantity', 'tags'],
      additionalProperties: false,
    });

    const union = discriminatedUnion('mode', [
      { mode: literal('free') },
      { mode: literal('flat'), amount: Number },
    ] as const);
    assert.deepStrictEqual(convertToJsonSchema(union), {
      oneOf: [
        { type: 'object', properties: { mode: { type: 'string', const: 'free' } }, required: ['mode'], additionalProperties: false, title: 'mode: free' },
        { type: 'object', properties: { mode: { type: 'string', const: 'flat' }, amount: { type: 'number' } }, required: ['mode', 'amount'], additionalProperties: false, title: 'mode: flat' },
      ],
      discriminator: { propertyName: 'mode' },
    });
  });

  test('type literal in a binding record is not interpreted as raw schema', () => {
    assert.deepStrictEqual(convertToJsonSchema({
      payments: array(discriminatedUnion('type', [
        { type: literal('COD'), enabled: Boolean },
        { type: literal('BANK_TRANSFER'), enabled: Boolean },
      ] as const)),
    }), {
      type: 'object',
      properties: {
        payments: {
          type: 'array',
          items: {
            oneOf: [
              { type: 'object', properties: { type: { type: 'string', const: 'COD' }, enabled: { type: 'boolean' } }, required: ['type', 'enabled'], additionalProperties: false, title: 'type: COD' },
              { type: 'object', properties: { type: { type: 'string', const: 'BANK_TRANSFER' }, enabled: { type: 'boolean' } }, required: ['type', 'enabled'], additionalProperties: false, title: 'type: BANK_TRANSFER' },
            ],
            discriminator: { propertyName: 'type' },
          },
        },
      },
      required: ['payments'],
      additionalProperties: false,
    });
  });

  test('raw JSON Schema is converted only through explicit marker', () => {
    const raw = { type: 'object', properties: { id: { type: 'string' } } } as const;
    assert.deepStrictEqual(convertToJsonSchema(rawJsonSchema(raw)), raw);
    assert.deepStrictEqual(convertToJsonSchema(union([literal('COD'), literal('BANK')] as const)), {
      oneOf: [{ type: 'string', const: 'COD' }, { type: 'string', const: 'BANK' }],
    });
  });

  test('OpenAPI structural descriptor contract for nested product-style variants', () => {
    const ProductSchema = {
      shipping: discriminatedUnion('mode', [
        { mode: literal('free') },
        { mode: literal('flat'), flatAmount: Number, discount: optional({ type: enumeration({ percent: 'percent', amount: 'amount' } as const), value: Number }) },
      ] as const),
      payments: array(discriminatedUnion('type', [
        { type: literal('COD'), enabled: Boolean },
        { type: literal('BANK_TRANSFER'), enabled: Boolean, accounts: array({ bankAccountId: String, enabled: Boolean }) },
      ] as const)),
    };

    assert.deepStrictEqual(convertToJsonSchema(ProductSchema), {
      type: 'object',
      properties: {
        shipping: {
          oneOf: [
            { type: 'object', properties: { mode: { type: 'string', const: 'free' } }, required: ['mode'], additionalProperties: false, title: 'mode: free' },
            {
              type: 'object',
              properties: {
                mode: { type: 'string', const: 'flat' },
                flatAmount: { type: 'number' },
                discount: {
                  type: 'object',
                  properties: { type: { type: 'string', enum: ['percent', 'amount'] }, value: { type: 'number' } },
                  required: ['type', 'value'],
                  additionalProperties: false,
                },
              },
              required: ['mode', 'flatAmount'],
              additionalProperties: false,
              title: 'mode: flat',
            },
          ],
          discriminator: { propertyName: 'mode' },
        },
        payments: {
          type: 'array',
          items: {
            oneOf: [
              { type: 'object', properties: { type: { type: 'string', const: 'COD' }, enabled: { type: 'boolean' } }, required: ['type', 'enabled'], additionalProperties: false, title: 'type: COD' },
              {
                type: 'object',
                properties: {
                  type: { type: 'string', const: 'BANK_TRANSFER' },
                  enabled: { type: 'boolean' },
                  accounts: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: { bankAccountId: { type: 'string' }, enabled: { type: 'boolean' } },
                      required: ['bankAccountId', 'enabled'],
                      additionalProperties: false,
                    },
                  },
                },
                required: ['type', 'enabled', 'accounts'],
                additionalProperties: false,
                title: 'type: BANK_TRANSFER',
              },
            ],
            discriminator: { propertyName: 'type' },
          },
        },
      },
      required: ['shipping', 'payments'],
      additionalProperties: false,
    });
  });

  test('generateOpenApiDocument converts route templates and parameter descriptors', () => {
    const builder = WebApplication.createBuilder();
    builder.configureServer({ port: 0, host: '127.0.0.1' });
    app = builder.build();

    const OrderRouteSchema = {
      orderId: String,
    };

    const OrderQuerySchema = {
      includeItems: optional(Boolean),
      limit: optional(Number),
    };

    const CreateOrderBodySchema = {
      customerName: String,
      items: array({ sku: String, quantity: integer() }),
    };

    const OrderResponseSchema = {
      id: String,
      customerName: String,
      status: String,
    };

    const dummyServiceToken = createToken<any>('DummyService');

    // Route with route, query, header, service, context, and body descriptors
    app.mapPost(
      '/api/v1/orders/:orderId',
      [
        route(OrderRouteSchema),
        query(OrderQuerySchema),
        header('X-Correlation-ID'),
        service(dummyServiceToken),
        context(),
        body(CreateOrderBodySchema),
      ],
      () => Results.ok(),
    )
      .withName('CreateOrder')
      .withSummary('Create an order')
      .withDescription('Creates a new customer order')
      .withTags('Orders', 'Checkout')
      .produces(201, OrderResponseSchema)
      .producesProblem(400)
      .withOpenApiDocs({ requestBody: { properties: {
        customerName: { example: 'Ada Lovelace' },
        'items[].sku': { example: 'SKU-001' },
        'items[].quantity': { schema: { type: 'integer', minimum: 1 } },
      } } });

    // Route with bare pattern params and no descriptors
    app.mapGet('/items/:itemId', () => Results.text('item'))
      .withName('GetItem')
      .withTags('Items')
      .produces(200);

    const doc = generateOpenApiDocument(app, {
      title: 'Store API',
      version: '1.2.3',
      description: 'API for Store',
    });

    assert.strictEqual(doc.openapi, '3.1.0');
    assert.strictEqual(doc.info.title, 'Store API');
    assert.strictEqual(doc.info.version, '1.2.3');
    assert.strictEqual(doc.info.description, 'API for Store');

    // Paths verification: :param converted to {param}
    const orderPost = doc.paths['/api/v1/orders/{orderId}']?.post;
    assert.ok(orderPost, 'POST /api/v1/orders/{orderId} should exist');
    assert.strictEqual(orderPost.operationId, 'CreateOrder');
    assert.strictEqual(orderPost.summary, 'Create an order');
    assert.strictEqual(orderPost.description, 'Creates a new customer order');
    assert.deepStrictEqual(orderPost.tags, ['Orders', 'Checkout']);

    // Parameters verification
    const params = orderPost.parameters ?? [];
    // Route param
    const routeParam = params.find((p) => p.name === 'orderId' && p.in === 'path');
    assert.ok(routeParam);
    assert.strictEqual(routeParam.required, true);
    assert.deepStrictEqual(routeParam.schema, { type: 'string' });

    // Query params
    const includeItemsParam = params.find((p) => p.name === 'includeItems' && p.in === 'query');
    assert.ok(includeItemsParam);
    assert.strictEqual(includeItemsParam.required, false);
    assert.deepStrictEqual(includeItemsParam.schema, { type: 'boolean' });

    const limitParam = params.find((p) => p.name === 'limit' && p.in === 'query');
    assert.ok(limitParam);
    assert.strictEqual(limitParam.required, false);
    assert.deepStrictEqual(limitParam.schema, { type: 'number' });

    // Header param
    const headerParam = params.find((p) => p.name === 'x-correlation-id' && p.in === 'header');
    assert.ok(headerParam);
    assert.strictEqual(headerParam.required, false);
    assert.deepStrictEqual(headerParam.schema, { type: 'string' });

    // Ensure service and context are NOT present in parameters
    assert.strictEqual(
      params.filter((p) => (p as any).source === 'service' || (p as any).source === 'context').length,
      0,
    );

    // Request body verification
    assert.ok(orderPost.requestBody);
    assert.strictEqual(orderPost.requestBody.required, true);
    const bodyContent = orderPost.requestBody.content['application/json'];
    assert.ok(bodyContent);
    assert.strictEqual(bodyContent.schema.type, 'object');
    assert.deepStrictEqual(bodyContent.schema.required, ['customerName', 'items']);
    assert.equal(bodyContent.schema.properties.customerName.example, 'Ada Lovelace');
    assert.equal(bodyContent.schema.properties.items.items.properties.sku.example, 'SKU-001');
    assert.deepStrictEqual(bodyContent.schema.properties.items.items.properties.quantity, { type: 'integer', minimum: 1 });

    // Responses verification
    const res201 = orderPost.responses['201'];
    assert.ok(res201);
    assert.strictEqual(res201.description, 'Created');
    assert.ok(res201.content?.['application/json']?.schema);

    const res400 = orderPost.responses['400'];
    assert.ok(res400);
    assert.strictEqual(res400.description, 'Bad Request');
    assert.deepStrictEqual(
      res400.content?.['application/problem+json']?.schema,
      { $ref: '#/components/schemas/ProblemDetails' },
    );
    assert.deepStrictEqual(doc.components?.schemas?.ProblemDetails, PROBLEM_DETAILS_SCHEMA);

    // Bare parameter in GET /items/{itemId}
    const itemGet = doc.paths['/items/{itemId}']?.get;
    assert.ok(itemGet);
    assert.strictEqual(itemGet.operationId, 'GetItem');
    const itemIdParam = itemGet.parameters?.find((p) => p.name === 'itemId' && p.in === 'path');
    assert.ok(itemIdParam);
    assert.strictEqual(itemIdParam.required, true);
    assert.deepStrictEqual(itemIdParam.schema, { type: 'string' });

    // Document-level tags
    const tagNames = doc.tags?.map((t) => t.name).sort();
    assert.deepStrictEqual(tagNames, ['Checkout', 'Items', 'Orders']);
  });

  test('OpenAPI accepts explicit adapters for external Standard Schema inputs', () => {
    const builder = WebApplication.createBuilder();
    app = builder.build();
    const ExternalSchema = {
      '~standard': {
        version: 1 as const,
        vendor: 'external-test',
        validate: (value: unknown) => ({ value }),
      },
    };
    app.mapPost('/external', [body(ExternalSchema)], () => Results.ok());

    const adapter = (schema: unknown) => schema === ExternalSchema
      ? { type: 'object', properties: { amount: { type: 'integer' } }, required: ['amount'], additionalProperties: false }
      : undefined;
    const adapted = generateOpenApiDocument(app, { schemaAdapters: [adapter] });
    assert.deepStrictEqual(adapted.paths['/external']?.post?.requestBody?.content['application/json']?.schema, {
      type: 'object', properties: { amount: { type: 'integer' } }, required: ['amount'], additionalProperties: false,
    });

    const withoutAdapter = generateOpenApiDocument(app);
    assert.deepStrictEqual(withoutAdapter.paths['/external']?.post?.requestBody?.content['application/json']?.schema, {});
  });

  test('addOpenApi + mapOpenApi serves OpenAPI JSON specification endpoint', async () => {
    const builder = WebApplication.createBuilder();
    builder.configureServer({ port: 0, host: '127.0.0.1' });

    // Register OpenAPI via DI
    addOpenApi(builder.services, {
      title: 'Customer Portal API',
      version: '3.0.0',
      description: 'Customer endpoints',
    });

    app = builder.build();

    app.mapGet('/customers', () => Results.json([{ id: 1, name: 'Alice' }]))
      .withName('GetCustomers')
      .withTags('Customers')
      .produces(200);

    // Map openapi endpoint
    mapOpenApi(app);

    await app.start();
    const port = app.listeningPort;

    const res = await fetch(`http://127.0.0.1:${port}/openapi/v1.json`);
    assert.strictEqual(res.status, 200);
    assert.ok(res.headers.get('content-type')?.includes('application/json'));

    const doc = (await res.json()) as any;
    assert.strictEqual(doc.openapi, '3.1.0');
    assert.strictEqual(doc.info.title, 'Customer Portal API');
    assert.strictEqual(doc.info.version, '3.0.0');
    assert.ok(doc.paths['/customers']?.get);
    assert.strictEqual(doc.paths['/customers']?.get?.operationId, 'GetCustomers');
  });

  test('Custom OpenAPI route and prototype method chaining', async () => {
    const builder = WebApplication.createBuilder();
    builder.configureServer({ port: 0, host: '127.0.0.1' });
    app = builder.build();

    app.mapGet('/ping', () => Results.text('pong'));

    // Chaining via app.mapOpenApi with custom path
    app.mapOpenApi('/api-docs.json', {
      title: 'Custom Ping API',
      version: '1.0.0',
    });

    await app.start();
    const port = app.listeningPort;

    const res = await fetch(`http://127.0.0.1:${port}/api-docs.json`);
    assert.strictEqual(res.status, 200);

    const doc = (await res.json()) as any;
    assert.strictEqual(doc.info.title, 'Custom Ping API');
    assert.ok(doc.paths['/ping']?.get);
  });

  test('generateOpenApiDocument automatically emits security schemes and 401/403 responses for authorized routes', () => {
    const builder = WebApplication.createBuilder();
    const testApp = builder.build();

    // 1. Public route without auth
    testApp.mapGet('/public', () => Results.text('public'));

    // 2. Protected route with default authorization
    testApp.mapGet('/protected', () => Results.text('protected'))
      .withMetadata('tsnx.auth.authorize', { policyName: 'Authenticated' });

    // 3. Protected route with custom scheme
    testApp.mapGet('/custom-auth', () => Results.text('custom'))
      .withMetadata('tsnx.auth.authorize', { schemes: ['CustomToken'] });

    // 4. Group with auth and one overridden anonymous route
    const group = testApp.mapGroup('/api')
      .withMetadata('tsnx.auth.authorize', { policyName: 'ApiUsers' });

    group.mapGet('/admin', () => Results.text('admin'));
    group.mapGet('/health', () => Results.text('health'))
      .withMetadata('tsnx.auth.allow_anonymous', true);

    const doc = generateOpenApiDocument(testApp);

    // Verify security components
    assert.ok(doc.components?.securitySchemes?.BearerAuth, 'components.securitySchemes.BearerAuth should exist');
    assert.strictEqual(doc.components.securitySchemes.BearerAuth.scheme, 'bearer');
    assert.strictEqual(doc.components.securitySchemes.BearerAuth.type, 'http');

    // Public route should not have security
    assert.strictEqual(doc.paths['/public']?.get?.security, undefined);
    assert.strictEqual(doc.paths['/public']?.get?.responses['401'], undefined);

    // Protected route should have BearerAuth and 401/403 Problem Details
    const protectedGet = doc.paths['/protected']?.get;
    assert.ok(protectedGet);
    assert.deepStrictEqual(protectedGet.security, [{ BearerAuth: [] }]);
    assert.ok(protectedGet.responses['401']);
    assert.strictEqual(protectedGet.responses['401'].description, 'Unauthorized');
    assert.ok(protectedGet.responses['403']);
    assert.strictEqual(protectedGet.responses['403'].description, 'Forbidden');

    // Custom scheme route
    const customGet = doc.paths['/custom-auth']?.get;
    assert.ok(customGet);
    assert.deepStrictEqual(customGet.security, [{ CustomToken: [] }]);

    // Group admin route inherits protection
    const adminGet = doc.paths['/api/admin']?.get;
    assert.ok(adminGet);
    assert.deepStrictEqual(adminGet.security, [{ BearerAuth: [] }]);
    assert.ok(adminGet.responses['401']);

    // Group health route explicitly allows anonymous
    const healthGet = doc.paths['/api/health']?.get;
    assert.ok(healthGet);
    assert.deepStrictEqual(healthGet.security, []);
    assert.strictEqual(healthGet.responses['401'], undefined);
  });
  test('named() schemas are emitted once under components.schemas and referenced with $ref', () => {
    app = WebApplication.createBuilder().build();
    const Role = named('Role', enumeration({ admin: 'admin', member: 'member' } as const));
    const Address = named('Address', { street: String, city: String });
    const User = named('User', {
      id: integer(),
      role: Role,
      address: optional(Address),
      previous: nullable(Address),
      tags: array(named('Tag', String)),
    });

    app.mapPost('/users', [body(User)], () => Results.ok()).produces(201, User);
    app.mapGet('/users', () => Results.ok()).produces(200, array(User));
    app.mapGet('/users/:id', [route({ id: integer() }), query({ role: optional(Role) })], () => Results.ok()).produces(200, User);

    const doc = generateOpenApiDocument(app);
    const userRef = { $ref: '#/components/schemas/User' };
    assert.deepStrictEqual(doc.paths['/users']?.post?.requestBody?.content['application/json']?.schema, userRef);
    assert.deepStrictEqual((doc.paths['/users']?.post?.responses['201'] as any).content['application/json'].schema, userRef);
    assert.deepStrictEqual((doc.paths['/users']?.get?.responses['200'] as any).content['application/json'].schema, { type: 'array', items: userRef });
    const roleParam = doc.paths['/users/{id}']?.get?.parameters?.find((p) => p.name === 'role');
    assert.deepStrictEqual(roleParam, { name: 'role', in: 'query', required: false, schema: { $ref: '#/components/schemas/Role' } });

    assert.deepStrictEqual(Object.keys(doc.components?.schemas ?? {}), ['Address', 'Role', 'Tag', 'User']);
    assert.deepStrictEqual(doc.components?.schemas?.User, {
      type: 'object',
      properties: {
        id: { type: 'integer' },
        role: { $ref: '#/components/schemas/Role' },
        address: { $ref: '#/components/schemas/Address' },
        previous: { anyOf: [{ $ref: '#/components/schemas/Address' }, { type: 'null' }] },
        tags: { type: 'array', items: { $ref: '#/components/schemas/Tag' } },
      },
      required: ['id', 'role', 'previous', 'tags'],
      additionalProperties: false,
    });
    assert.deepStrictEqual(doc.components?.schemas?.Role, { type: 'string', enum: ['admin', 'member'] });
    assert.deepStrictEqual(doc.components?.schemas?.Address, {
      type: 'object',
      properties: { street: { type: 'string' }, city: { type: 'string' } },
      required: ['street', 'city'],
      additionalProperties: false,
    });
  });

  test('recursive schemas declared with named() and lazy() reference themselves', () => {
    app = WebApplication.createBuilder().build();
    interface Category { name: string; children: Category[] }
    const CategorySchema = named('Category', {
      name: String,
      children: array(lazy<Category>((): SchemaField => CategorySchema)),
    });
    app.mapGet('/categories', () => Results.ok()).produces(200, CategorySchema);

    const doc = generateOpenApiDocument(app);
    assert.deepStrictEqual(doc.components?.schemas?.Category, {
      type: 'object',
      properties: {
        name: { type: 'string' },
        children: { type: 'array', items: { $ref: '#/components/schemas/Category' } },
      },
      required: ['name', 'children'],
      additionalProperties: false,
    });

    assert.throws(() => convertToJsonSchema(CategorySchema), /recursive/);
  });

  test('convertToJsonSchema inlines named() schemas unless given a registry', () => {
    const Address = named('Address', { city: String });
    assert.deepStrictEqual(convertToJsonSchema({ home: Address }), {
      type: 'object',
      properties: { home: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'], additionalProperties: false } },
      required: ['home'],
      additionalProperties: false,
    });

    const registry = new OpenApiSchemaRegistry();
    assert.deepStrictEqual(convertToJsonSchema({ home: Address, work: optional(Address) }, registry), {
      type: 'object',
      properties: { home: { $ref: '#/components/schemas/Address' }, work: { $ref: '#/components/schemas/Address' } },
      required: ['home'],
      additionalProperties: false,
    });
    assert.deepStrictEqual(Object.keys(registry.schemas), ['Address']);
  });

  test('two different schemas with the same component name are rejected', () => {
    app = WebApplication.createBuilder().build();
    app.mapPost('/a', [body(named('Payload', { a: String }))], () => Results.ok());
    app.mapPost('/b', [body(named('Payload', { b: String }))], () => Results.ok());
    assert.throws(() => generateOpenApiDocument(app!), /'Payload' is used by two different schemas/);
  });

  test('schemaReferenceId renames or inlines named() schemas', () => {
    app = WebApplication.createBuilder().build();
    const Role = named('Role', enumeration({ admin: 'admin' } as const));
    const User = named('User', { role: Role });
    app.mapPost('/users', [body(User)], () => Results.ok());

    const doc = generateOpenApiDocument(app, {
      schemaReferenceId: (name) => name === 'Role' ? null : `Api.${name}`,
    });
    assert.deepStrictEqual(doc.paths['/users']?.post?.requestBody?.content['application/json']?.schema, { $ref: '#/components/schemas/Api.User' });
    assert.deepStrictEqual(doc.components?.schemas?.['Api.User']?.properties?.role, { type: 'string', enum: ['admin'] });
    assert.strictEqual(doc.components?.schemas?.Role, undefined);
  });

  test('application-supplied component schemas win over generated ones', () => {
    app = WebApplication.createBuilder().build();
    app.mapPost('/users', [body(named('User', { name: String }))], () => Results.ok()).producesProblem(400);
    const customProblem = { type: 'object', description: 'custom' };
    const doc = generateOpenApiDocument(app, {
      components: { schemas: { User: { type: 'object', description: 'hand-written' }, ProblemDetails: customProblem } },
    });
    assert.deepStrictEqual(doc.components?.schemas?.User, { type: 'object', description: 'hand-written' });
    assert.deepStrictEqual(doc.components?.schemas?.ProblemDetails, customProblem);
    assert.deepStrictEqual(doc.paths['/users']?.post?.requestBody?.content['application/json']?.schema, { $ref: '#/components/schemas/User' });
  });

  test('request body docs on a named schema are applied to a local copy, not the shared component', () => {
    app = WebApplication.createBuilder().build();
    const Item = named('Item', { sku: String, quantity: integer() });
    const Order = named('Order', { customerName: String, items: array(Item), billing: nullable(named('Billing', { city: String })) });
    app.mapPost('/orders', [body(Order)], () => Results.ok())
      .withOpenApiDocs({ requestBody: { properties: {
        customerName: { example: 'Ada Lovelace' },
        'items[].sku': { example: 'SKU-001' },
        'billing.city': { example: 'Oslo' },
      } } });
    app.mapPut('/orders', [body(Order)], () => Results.ok());

    const doc = generateOpenApiDocument(app);
    const documented = doc.paths['/orders']?.post?.requestBody?.content['application/json']?.schema;
    assert.equal(documented.properties.customerName.example, 'Ada Lovelace');
    assert.equal(documented.properties.items.items.properties.sku.example, 'SKU-001');
    assert.equal(documented.properties.billing.anyOf[0].properties.city.example, 'Oslo');
    assert.deepStrictEqual(documented.properties.items.items.properties.quantity, { type: 'integer' });

    assert.deepStrictEqual(doc.paths['/orders']?.put?.requestBody?.content['application/json']?.schema, { $ref: '#/components/schemas/Order' });
    assert.strictEqual(doc.components?.schemas?.Order?.properties?.customerName?.example, undefined);
    assert.deepStrictEqual(doc.components?.schemas?.Order?.properties?.items, { type: 'array', items: { $ref: '#/components/schemas/Item' } });
    assert.strictEqual(doc.components?.schemas?.Item?.properties?.sku?.example, undefined);
    assert.strictEqual(doc.components?.schemas?.Billing?.properties?.city?.example, undefined);
  });

  test('schema adapters can register components through the adapter context', () => {
    app = WebApplication.createBuilder().build();
    const Money = {
      '~standard': { version: 1 as const, vendor: 'external-test', validate: (value: unknown) => ({ value }) },
    };
    app.mapPost('/pay', [body(Money)], () => Results.ok());
    app.mapPost('/refund', [body(Money)], () => Results.ok());

    const doc = generateOpenApiDocument(app, {
      schemaAdapters: [(schema, context) => schema === Money
        ? context.registerSchema('Money', { type: 'object', properties: { amount: { type: 'integer' } } }, Money)
        : undefined],
    });
    assert.deepStrictEqual(doc.paths['/pay']?.post?.requestBody?.content['application/json']?.schema, { $ref: '#/components/schemas/Money' });
    assert.deepStrictEqual(doc.paths['/refund']?.post?.requestBody?.content['application/json']?.schema, { $ref: '#/components/schemas/Money' });
    assert.deepStrictEqual(doc.components?.schemas?.Money, { type: 'object', properties: { amount: { type: 'integer' } } });
  });

  test('named discriminated union variants become $refs with a discriminator mapping', () => {
    app = WebApplication.createBuilder().build();
    const Card = named('CardPayment', { type: literal('card'), last4: String });
    const Bank = named('BankPayment', { type: enumeration({ sepa: 'sepa', ach: 'ach' } as const), iban: String });
    const Payment = discriminatedUnion('type', [Card, Bank, { type: literal('cash') }]);
    app.mapPost('/payments', [body({ payment: Payment })], () => Results.ok())
      .withOpenApiDocs({ requestBody: { properties: { 'payment.last4': { example: '4242' } } } });
    app.mapPut('/payments', [body({ payment: Payment })], () => Results.ok());

    const doc = generateOpenApiDocument(app);
    const payment = doc.paths['/payments']?.put?.requestBody?.content['application/json']?.schema.properties.payment;
    assert.deepStrictEqual(payment, {
      oneOf: [
        { $ref: '#/components/schemas/CardPayment' },
        { $ref: '#/components/schemas/BankPayment' },
        {
          type: 'object',
          properties: { type: { type: 'string', const: 'cash' } },
          required: ['type'],
          additionalProperties: false,
          title: 'type: cash',
        },
      ],
      discriminator: {
        propertyName: 'type',
        mapping: {
          card: '#/components/schemas/CardPayment',
          sepa: '#/components/schemas/BankPayment',
          ach: '#/components/schemas/BankPayment',
        },
      },
    });
    assert.deepStrictEqual(doc.components?.schemas?.CardPayment, {
      type: 'object',
      properties: { type: { type: 'string', const: 'card' }, last4: { type: 'string' } },
      required: ['type', 'last4'],
      additionalProperties: false,
    });

    const documented = doc.paths['/payments']?.post?.requestBody?.content['application/json']?.schema.properties.payment;
    assert.equal(documented.oneOf[0].properties.last4.example, '4242');
    assert.strictEqual(doc.components?.schemas?.CardPayment?.properties?.last4?.example, undefined);

    assert.deepStrictEqual(convertToJsonSchema(Payment).oneOf[0].title, 'type: card');
  });
});
