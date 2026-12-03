import {
  ARRAY_SYMBOL, ArrayDescriptor, BindingSchema, DISCRIMINATED_UNION_SYMBOL,
  DiscriminatedUnionDescriptor, ENUM_SYMBOL, EnumDescriptor, EnumValue,
  INTEGER_SYMBOL, IntegerDescriptor, ISO_DATE_SYMBOL, IsoDateDescriptor, LAZY_SYMBOL, LazyDescriptor,
  LITERAL_SYMBOL, LiteralDescriptor, NAMED_SYMBOL, NamedDescriptor,
  NULLABLE_SYMBOL, NullableDescriptor, OBJECT_SYMBOL, ObjectDescriptor, PrimitiveDescriptor,
  OPTIONAL_SYMBOL, OptionalDescriptor, RAW_JSON_SCHEMA_SYMBOL,
  RawJsonSchemaDescriptor, SchemaField, UNION_SYMBOL, UnionDescriptor, DiscriminatedVariant, InferObject,
} from './types.js';

export function optional<T extends SchemaField>(inner: T): OptionalDescriptor<T> {
  return { [OPTIONAL_SYMBOL]: true, inner };
}
export function nullable<T extends SchemaField>(inner: T): NullableDescriptor<T> {
  return { [NULLABLE_SYMBOL]: true, inner };
}
export function array<T extends SchemaField>(inner: T): ArrayDescriptor<T> {
  return { [ARRAY_SYMBOL]: true, inner };
}

export function enumeration<const E extends Record<string, EnumValue>>(enumObject: E): EnumDescriptor<E> {
  const values = Object.entries(enumObject)
    .filter(([key, value]) => !(typeof value === 'string' && typeof enumObject[value] === 'number' && /^\d+$/.test(key)))
    .map(([, value]) => value);
  return { [ENUM_SYMBOL]: true, values: [...new Set(values)] } as unknown as EnumDescriptor<E>;
}

export function literal<const T extends string | number | boolean | null>(value: T): LiteralDescriptor<T> {
  return { [LITERAL_SYMBOL]: true, value };
}

export function union<const V extends readonly [SchemaField, ...SchemaField[]]>(variants: V): UnionDescriptor<V> {
  return { [UNION_SYMBOL]: true, variants };
}

type DiscriminatedOutput<V extends readonly DiscriminatedVariant[]> = {
  [I in keyof V]: V[I] extends NamedDescriptor<infer S extends BindingSchema> ? InferObject<S>
    : V[I] extends BindingSchema ? InferObject<V[I]>
    : never
}[number];

export function discriminatedUnion<
  const K extends string,
  const V extends readonly [DiscriminatedVariant, ...DiscriminatedVariant[]],
>(discriminator: K, variants: V): DiscriminatedUnionDescriptor<K, V, DiscriminatedOutput<V>> {
  const seen = new Set<unknown>();
  for (const variant of variants) {
    const schema = getDiscriminatedVariantSchema(variant);
    const values = getDiscriminatorValues(schema[discriminator]);
    if (!values.length) {
      throw new TypeError(`Each discriminated union variant must define '${discriminator}' with literal() or enumeration()`);
    }
    for (const value of values) {
      if (seen.has(value)) throw new TypeError(`Discriminator '${discriminator}' has duplicate value ${JSON.stringify(value)}`);
      seen.add(value);
    }
  }
  return { [DISCRIMINATED_UNION_SYMBOL]: true, discriminator, variants } as DiscriminatedUnionDescriptor<K, V, DiscriminatedOutput<V>>;
}

/** Returns the object schema of a discriminated union variant, looking through `named()`. */
export function getDiscriminatedVariantSchema(variant: DiscriminatedVariant): BindingSchema {
  const schema: unknown = isNamedDescriptor(variant) ? variant.inner : variant;
  if (!schema || typeof schema !== 'object' || Array.isArray(schema) || Object.getOwnPropertySymbols(schema).length > 0) {
    throw new TypeError('Each discriminated union variant must be an object schema, optionally wrapped in named()');
  }
  return schema as BindingSchema;
}

/** Explicitly retain unknown object properties. */
export function passthroughObject<const S extends BindingSchema>(schema: S): ObjectDescriptor<S> {
  return { [OBJECT_SYMBOL]: true, schema, unknownProperties: 'passthrough' };
}

export function integer(): IntegerDescriptor {
  return { [INTEGER_SYMBOL]: true };
}
export function isoDate(): IsoDateDescriptor {
  return { [ISO_DATE_SYMBOL]: true };
}

export function rawJsonSchema<const S extends Record<string, unknown>>(schema: S): RawJsonSchemaDescriptor<S> {
  return { [RAW_JSON_SCHEMA_SYMBOL]: true, schema };
}

const SCHEMA_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

/**
 * Gives a schema a stable name. Binding is unchanged; OpenAPI generation emits the schema once under
 * `components.schemas[name]` and references it with `$ref` wherever the same descriptor is used.
 */
export function named<const T extends SchemaField>(name: string, schema: T): NamedDescriptor<T> {
  if (typeof name !== 'string' || !SCHEMA_NAME_PATTERN.test(name)) {
    throw new TypeError(`Schema name '${String(name)}' must match ${SCHEMA_NAME_PATTERN}`);
  }
  if (schema === undefined || schema === null) throw new TypeError(`named('${name}') requires a schema`);
  return { [NAMED_SYMBOL]: true, name, inner: schema };
}

/**
 * Defers schema resolution, for recursive or forward-declared schemas. Give the bound type explicitly and
 * annotate the callback's return type so TypeScript does not report a circular initializer:
 * `children: array(lazy<Category>((): SchemaField => CategorySchema))`.
 */
export function lazy<T = unknown>(resolve: () => SchemaField): LazyDescriptor<T> {
  if (typeof resolve !== 'function') throw new TypeError('lazy() requires a function that returns a schema');
  return { [LAZY_SYMBOL]: true, resolve };
}

const MAX_REFERENCE_DEPTH = 64;

/** Removes `named()` and `lazy()` wrappers and returns the schema they point to. */
export function unwrapSchemaReference<T = SchemaField>(field: unknown): T {
  let current: any = field;
  for (let depth = 0; isNamedDescriptor(current) || isLazyDescriptor(current); depth++) {
    if (depth >= MAX_REFERENCE_DEPTH) throw new TypeError('Schema references named()/lazy() form a cycle without a concrete schema');
    current = isNamedDescriptor(current) ? current.inner : current.resolve();
  }
  return current as T;
}

function getDiscriminatorValues(field: SchemaField | undefined): unknown[] {
  field = unwrapSchemaReference(field);
  if (isOptional(field)) return [];
  if (isNullable(field)) return getDiscriminatorValues(field.inner);
  if (isLiteralDescriptor(field)) return [field.value];
  if (isEnumDescriptor(field)) return [...field.values];
  return [];
}

export function isOptional(field: any): field is OptionalDescriptor {
  return Boolean(field && typeof field === 'object' && field[OPTIONAL_SYMBOL] === true);
}
export function isNullable(field: any): field is NullableDescriptor {
  return Boolean(field && typeof field === 'object' && field[NULLABLE_SYMBOL] === true);
}
export function isArrayDescriptor(field: any): field is ArrayDescriptor {
  return Boolean(field && typeof field === 'object' && field[ARRAY_SYMBOL] === true);
}
export function isEnumDescriptor(field: any): field is EnumDescriptor {
  return Boolean(field && typeof field === 'object' && field[ENUM_SYMBOL] === true);
}
export function isLiteralDescriptor(field: any): field is LiteralDescriptor {
  return Boolean(field && typeof field === 'object' && field[LITERAL_SYMBOL] === true);
}
export function isUnionDescriptor(field: any): field is UnionDescriptor {
  return Boolean(field && typeof field === 'object' && field[UNION_SYMBOL] === true);
}
export function isObjectDescriptor(field: any): field is ObjectDescriptor {
  return Boolean(field && typeof field === 'object' && field[OBJECT_SYMBOL] === true);
}
export function isDiscriminatedUnionDescriptor(field: any): field is DiscriminatedUnionDescriptor {
  return Boolean(field && typeof field === 'object' && field[DISCRIMINATED_UNION_SYMBOL] === true);
}
export function isIntegerDescriptor(field: any): field is IntegerDescriptor {
  return Boolean(field && typeof field === 'object' && field[INTEGER_SYMBOL] === true);
}
export function isIsoDateDescriptor(field: any): field is IsoDateDescriptor {
  return Boolean(field && typeof field === 'object' && field[ISO_DATE_SYMBOL] === true);
}
export function isNamedDescriptor(field: any): field is NamedDescriptor {
  return Boolean(field && typeof field === 'object' && field[NAMED_SYMBOL] === true);
}
export function isLazyDescriptor(field: any): field is LazyDescriptor {
  return Boolean(field && typeof field === 'object' && field[LAZY_SYMBOL] === true);
}
export function isRawJsonSchemaDescriptor(field: any): field is RawJsonSchemaDescriptor {
  return Boolean(field && typeof field === 'object' && field[RAW_JSON_SCHEMA_SYMBOL] === true);
}

/** Normalize legacy primitive constructors into inspectable descriptor data. */
export function getPrimitiveDescriptor(field: unknown): PrimitiveDescriptor | undefined {
  if (field === String) return { kind: 'primitive', type: 'string' };
  if (field === Number) return { kind: 'primitive', type: 'number' };
  if (field === Boolean) return { kind: 'primitive', type: 'boolean' };
  return undefined;
}
