# @tsnx/openapi

TSNX OpenAPI 3.1 Document Generation via Static Endpoint Introspection.

## Features

- **Static Endpoint Introspection**: Generates complete OpenAPI 3.1 specifications directly from route handler metadata without executing handlers.
- **Descriptor Schema Conversion**: Converts TSNX structural descriptors, including enums, literals, unions, and nested strict objects, into OpenAPI schemas.
- **Reusable Schema Components**: Schemas wrapped in `named()` are emitted once under `components.schemas` and referenced with `$ref`, including recursive schemas.
- **Built-in Route Handler**: Direct integration with `app.mapOpenApi('/openapi/v1.json')`.

## Installation

```bash
npm install @tsnx/openapi @tsnx/web
```

## Quick Example

```typescript
import { WebApplication } from '@tsnx/web';
import '@tsnx/openapi';

const builder = WebApplication.createBuilder();
builder.addOpenApi();
const app = builder.build();

app.mapGet('/items', () => ({ items: [] }))
  .withName('GetItems')
  .withSummary('Retrieve all items');

app.mapPost('/items', [body(CreateItemSchema)], createItem)
  .withName('CreateItem')
  .withOpenApiDocs({
    requestBody: {
      properties: {
        status: { enum: ['draft', 'active'], example: 'draft' },
        'variants[].sku': { example: 'SKU-001' },
        legacyCode: { schema: { type: 'string', deprecated: true } },
      },
    },
  });

app.mapOpenApi('/openapi/v1.json');

await app.run();
```

## Schema components and `$ref`

Plain descriptors are written inline wherever they are used. Give a schema a
name with `named()` to emit it once under `components.schemas` and reference it
with `$ref`, as ASP.NET Core does for each complex type:

```typescript
import { array, enumeration, integer, lazy, named, optional, type SchemaField } from '@tsnx/web';

export const Role = named('Role', enumeration({ admin: 'admin', member: 'member' } as const));
export const Address = named('Address', { street: String, city: String });
export const User = named('User', { id: integer(), role: Role, address: optional(Address) });

// Recursive schemas: give lazy() the bound type and annotate the callback's return type.
interface Category { name: string; children: Category[] }
export const CategorySchema = named('Category', {
  name: String,
  children: array(lazy<Category>((): SchemaField => CategorySchema)),
});

app.mapPost('/users', [body(User)], createUser).produces(201, User);
// requestBody and the 201 response both become { "$ref": "#/components/schemas/User" }
```

- `named()` does not change binding: the request is validated against the inner schema.
- A component is identified by its `named()` value. Define each schema once and
  reuse that value; two different schemas with the same name fail generation.
- Route and query schemas are always expanded into parameters. Named fields
  inside them, such as an enum, become `$ref`s.
- `discriminatedUnion()` variants may be `named()`: they become `$ref`s and
  their discriminator values are listed in `discriminator.mapping`.
- Problem responses reference a shared `ProblemDetails` component.
- Component schemas you pass in `components.schemas` take precedence over
  generated schemas with the same name, including `ProblemDetails`.
- `.withOpenApiDocs()` request body docs apply to a copy in that operation, so
  the shared component is unchanged for other endpoints.

Use `schemaReferenceId` to rename components, or return `null` to inline a schema:

```typescript
builder.addOpenApi({
  schemaReferenceId: (name) => name === 'Role' ? null : `Shop.${name}`,
});
```

`convertToJsonSchema(schema)` inlines named schemas. Pass an
`OpenApiSchemaRegistry` to collect components yourself:
`convertToJsonSchema(schema, registry)` and then read `registry.schemas`.

## External schema packages

Standard Schema parsers own request parsing and validation. OpenAPI generation
does not inspect their implementation objects. Supply an adapter when exporting
an external schema:

```typescript
const options = {
  schemaAdapters: [
    (schema: unknown) => schema === CreateItemSchema
      ? { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
      : undefined,
  ],
};

app.mapOpenApi('/openapi/v1.json', options);
```

Adapters return a JSON Schema object for schemas they recognize and `undefined`
otherwise. An adapter can also emit a component and return its `$ref` through
the context it receives:

```typescript
(schema, context) => schema === MoneySchema
  ? context.registerSchema('Money', { type: 'object', properties: { amount: { type: 'integer' } } }, MoneySchema)
  : undefined
```
 Without a matching adapter, an external schema is emitted as `{}`.
Native TSNX descriptors continue to generate their OpenAPI schema directly.

Use `.withOpenApiDocs()` for endpoint-specific request body examples or schema
overrides. Property paths use dots for objects and `[]` to traverse array items.
Native `enumeration()` and `literal()` descriptors should be preferred over
enum metadata because they also enforce the request contract at runtime.

## License

MIT
