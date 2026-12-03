import {
  BindingSchema, isArrayDescriptor, isDiscriminatedUnionDescriptor, isEnumDescriptor,
  isIntegerDescriptor, isIsoDateDescriptor, isLiteralDescriptor, isNullable,
  isObjectDescriptor, isOptional, isRawJsonSchemaDescriptor, isUnionDescriptor, getPrimitiveDescriptor,
  isStandardSchema, isNamedDescriptor, isLazyDescriptor, NamedDescriptor,
  DiscriminatedUnionDescriptor, getDiscriminatedVariantSchema,
} from '@tsnx/web';

/** Component name under which the RFC 9457 problem details schema is registered. */
export const PROBLEM_DETAILS_SCHEMA_NAME = 'ProblemDetails';

export const PROBLEM_DETAILS_SCHEMA = {
  type: 'object',
  properties: {
    type: { type: 'string' }, title: { type: 'string' }, status: { type: 'integer' },
    detail: { type: 'string' }, instance: { type: 'string' },
    errors: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
    issues: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' } }, required: ['path', 'code', 'message'], additionalProperties: false } },
  },
  required: ['type', 'title', 'status'],
} as const;

/**
 * Decides the component name of a `named()` schema. Return `null` to inline the schema instead of
 * emitting a `$ref`, or `undefined` to keep the default name.
 */
export type OpenApiSchemaReferenceId = (name: string, schema: NamedDescriptor) => string | null | undefined;

export interface OpenApiSchemaRegistryOptions {
  /** Component schemas supplied by the application. They win over generated schemas with the same name. */
  readonly existing?: Record<string, unknown>;
  readonly referenceId?: OpenApiSchemaReferenceId;
}

const COMPONENT_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

/**
 * Collects `components.schemas` while a document is generated. Each `named()` descriptor is emitted
 * once and referenced with `$ref` everywhere else; recursive schemas resolve to a `$ref` to themselves.
 */
export class OpenApiSchemaRegistry {
  /** Schemas generated for this document, in the order they were first referenced. */
  public readonly schemas: Record<string, any> = {};
  private readonly existing: Record<string, unknown>;
  private readonly namesByDescriptor = new Map<object, string>();
  private readonly descriptorsByName = new Map<string, object>();
  private readonly inlining = new Set<object>();

  public constructor(private readonly options: OpenApiSchemaRegistryOptions = {}) {
    this.existing = options.existing ?? {};
  }

  /** Converts a `named()` descriptor to a `$ref`, emitting its component on first use. */
  public reference(descriptor: NamedDescriptor, build: (inner: unknown) => any): any {
    const known = this.namesByDescriptor.get(descriptor);
    if (known) return refTo(known);

    const custom = this.options.referenceId?.(descriptor.name, descriptor);
    if (custom === null) return this.inline(descriptor, build);
    const name = custom ?? descriptor.name;
    if (!COMPONENT_NAME_PATTERN.test(name)) {
      throw new TypeError(`OpenAPI schema component name '${name}' must match ${COMPONENT_NAME_PATTERN}`);
    }
    this.claim(name, descriptor);
    if (!(name in this.existing)) {
      this.schemas[name] = {};
      this.schemas[name] = build(descriptor.inner);
    }
    return refTo(name);
  }

  /** Registers a ready-made JSON Schema as a component, for schema adapters and built-in schemas. */
  public register(name: string, schema: unknown, owner: object = schema as object): any {
    if (!COMPONENT_NAME_PATTERN.test(name)) {
      throw new TypeError(`OpenAPI schema component name '${name}' must match ${COMPONENT_NAME_PATTERN}`);
    }
    if (this.namesByDescriptor.get(owner) !== name) this.claim(name, owner);
    if (!(name in this.existing) && !(name in this.schemas)) this.schemas[name] = schema;
    return refTo(name);
  }

  /** Looks up a component schema by `$ref`, from the generated or application-supplied schemas. */
  public resolve(ref: string): any | undefined {
    const prefix = '#/components/schemas/';
    if (!ref.startsWith(prefix)) return undefined;
    const name = decodeURIComponent(ref.slice(prefix.length)).replace(/~1/g, '/').replace(/~0/g, '~');
    return this.existing[name] ?? this.schemas[name];
  }

  private claim(name: string, owner: object): void {
    const current = this.descriptorsByName.get(name);
    if (current && current !== owner) {
      throw new TypeError(
        `OpenAPI schema component name '${name}' is used by two different schemas. ` +
        'Define the schema once and reuse the same named() value, or give each schema its own name.',
      );
    }
    this.descriptorsByName.set(name, owner);
    this.namesByDescriptor.set(owner, name);
  }

  private inline(descriptor: NamedDescriptor, build: (inner: unknown) => any): any {
    if (this.inlining.has(descriptor)) {
      throw new TypeError(`Schema '${descriptor.name}' is recursive and cannot be inlined; let it be emitted as a component`);
    }
    this.inlining.add(descriptor);
    try {
      return build(descriptor.inner);
    } finally {
      this.inlining.delete(descriptor);
    }
  }
}

function refTo(name: string): { $ref: string } {
  return { $ref: `#/components/schemas/${name.replace(/~/g, '~0').replace(/\//g, '~1')}` };
}

const MAX_INLINE_DEPTH = 64;

/**
 * Converts a binding schema field to JSON Schema. With a registry, `named()` schemas become `$ref`s;
 * without one they are inlined, and recursive schemas are rejected.
 */
export function convertSchemaFieldToJsonSchema(field: any, registry?: OpenApiSchemaRegistry, depth = 0): any {
  if (!field) return {};
  const convert = (inner: any): any => convertSchemaFieldToJsonSchema(inner, registry, depth + 1);
  if (isNamedDescriptor(field)) {
    if (registry) return registry.reference(field, (inner) => convertSchemaFieldToJsonSchema(inner, registry));
    if (depth >= MAX_INLINE_DEPTH) {
      throw new TypeError(`Schema '${field.name}' is recursive; convert it with an OpenApiSchemaRegistry to emit $ref`);
    }
    return convert(field.inner);
  }
  if (isLazyDescriptor(field)) {
    if (depth >= MAX_INLINE_DEPTH) {
      throw new TypeError('lazy() schema is recursive; wrap the recursive schema in named() and convert it with an OpenApiSchemaRegistry');
    }
    return convertSchemaFieldToJsonSchema(field.resolve(), registry, depth + 1);
  }
  if (isOptional(field)) return convert(field.inner);
  if (isNullable(field)) {
    const inner = convert(field.inner);
    if (typeof inner.type === 'string') return { ...inner, type: [...new Set([inner.type, 'null'])] };
    if (Array.isArray(inner.type)) return inner.type.includes('null') ? inner : { ...inner, type: [...inner.type, 'null'] };
    return { anyOf: [inner, { type: 'null' }] };
  }
  if (isArrayDescriptor(field)) return { type: 'array', items: convert(field.inner) };
  if (isEnumDescriptor(field)) {
    const values = [...field.values];
    const types = [...new Set(values.map((value) => typeof value === 'number' ? 'number' : 'string'))];
    return { ...(types.length === 1 ? { type: types[0] } : {}), enum: values };
  }
  if (isLiteralDescriptor(field)) return { type: field.value === null ? 'null' : typeof field.value, const: field.value };
  if (isIntegerDescriptor(field)) return { type: 'integer' };
  if (isIsoDateDescriptor(field)) return { type: 'string', format: 'date-time' };
  if (isUnionDescriptor(field)) return { oneOf: field.variants.map(convert) };
  if (isDiscriminatedUnionDescriptor(field)) return convertDiscriminatedUnion(field, registry, depth);
  if (isObjectDescriptor(field)) return convertBindingSchemaToJsonSchema(field.schema, field.unknownProperties === 'reject', registry, depth + 1);
  if (isRawJsonSchemaDescriptor(field)) return field.schema;
  if (isStandardSchema(field)) return {};
  const primitive = getPrimitiveDescriptor(field);
  if (primitive) return { type: primitive.type };
  if (isBindingSchema(field)) return convertBindingSchemaToJsonSchema(field, true, registry, depth + 1);
  return {};
}

/**
 * Inline variants get a `title` naming their discriminator values. Named variants become `$ref`s and
 * are listed in `discriminator.mapping`, so clients can pick the variant without trying each one.
 */
function convertDiscriminatedUnion(field: DiscriminatedUnionDescriptor, registry: OpenApiSchemaRegistry | undefined, depth: number): any {
  const mapping: Record<string, string> = {};
  const oneOf = field.variants.map((variant) => {
    const schema = getDiscriminatedVariantSchema(variant);
    const values = getDiscriminatorValues(schema[field.discriminator]);
    const title = `${field.discriminator}: ${values.map((item) => String(item)).join(' | ')}`;
    const inline = (): any => ({ ...convertBindingSchemaToJsonSchema(schema, true, registry, depth + 1), title });
    if (!isNamedDescriptor(variant)) return inline();
    if (!registry) {
      if (depth >= MAX_INLINE_DEPTH) {
        throw new TypeError(`Schema '${variant.name}' is recursive; convert it with an OpenApiSchemaRegistry to emit $ref`);
      }
      return inline();
    }
    const converted = registry.reference(variant, (inner) => convertBindingSchemaToJsonSchema(inner as BindingSchema, true, registry));
    if (typeof converted?.$ref !== 'string') return { ...converted, title };
    for (const value of values) mapping[String(value)] = converted.$ref;
    return converted;
  });
  return {
    oneOf,
    discriminator: {
      propertyName: field.discriminator,
      ...(Object.keys(mapping).length ? { mapping } : {}),
    },
  };
}

function getDiscriminatorValues(field: any): unknown[] {
  let value = field;
  while (isOptional(value) || isNullable(value) || isNamedDescriptor(value) || isLazyDescriptor(value)) {
    value = isLazyDescriptor(value) ? value.resolve() : value.inner;
  }
  return isLiteralDescriptor(value)
    ? [value.value]
    : isEnumDescriptor(value)
      ? [...value.values]
      : [];
}

export function convertBindingSchemaToJsonSchema(schema: BindingSchema, strict = true, registry?: OpenApiSchemaRegistry, depth = 0): any {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} };
  const properties: Record<string, any> = {};
  const required: string[] = [];
  for (const [key, field] of Object.entries(schema)) {
    properties[key] = convertSchemaFieldToJsonSchema(field, registry, depth);
    if (!isOptionalField(field)) required.push(key);
  }
  return {
    type: 'object', properties,
    ...(required.length ? { required } : {}),
    additionalProperties: strict ? false : true,
  };
}

export function convertToJsonSchema(input: any, registry?: OpenApiSchemaRegistry): any {
  if (!input) return {};
  if (isStandardSchema(input)) return {};
  if (isRawJsonSchemaDescriptor(input)) return input.schema;
  if (isBindingSchema(input) || isObjectDescriptor(input)) return convertSchemaFieldToJsonSchema(input, registry);
  if (getPrimitiveDescriptor(input) || isNamedDescriptor(input) || isLazyDescriptor(input) ||
      isOptional(input) || isNullable(input) || isArrayDescriptor(input) || isEnumDescriptor(input) ||
      isLiteralDescriptor(input) || isUnionDescriptor(input) || isDiscriminatedUnionDescriptor(input) ||
      isIntegerDescriptor(input) || isIsoDateDescriptor(input)) return convertSchemaFieldToJsonSchema(input, registry);
  return {};
}

function isOptionalField(field: unknown): boolean {
  let current: any = field;
  while (isNamedDescriptor(current)) current = current.inner;
  return isOptional(current);
}

function isBindingSchema(value: unknown): value is BindingSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isRawJsonSchemaDescriptor(value) &&
    !isObjectDescriptor(value) && !isArrayDescriptor(value) && !isEnumDescriptor(value) && !isLiteralDescriptor(value) &&
    !isOptional(value) && !isNullable(value) && !isUnionDescriptor(value) && !isDiscriminatedUnionDescriptor(value) &&
    !isIntegerDescriptor(value) && !isIsoDateDescriptor(value) && !isNamedDescriptor(value) && !isLazyDescriptor(value);
}
