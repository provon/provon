import { Validator, type Schema, type SchemaDraft } from '@cfworker/json-schema';

const MAX_SCHEMA_BYTES = 32_768;
const MAX_SCHEMA_NODES = 512;
const MAX_JSON_DEPTH = 32;
const MAX_VALUE_NODES = 10_000;

/** Request-local validators. No dynamic code generation, network resolution or stored values. */
export function createGuardrailJsonValidator() {
  const validators = new Map<string, Validator>();
  return (schema: unknown, value: unknown) => {
    if (
      typeof schema !== 'boolean' &&
      (!schema || typeof schema !== 'object' || Array.isArray(schema))
    )
      throw new Error('schema_invalid');
    const json = JSON.stringify(schema);
    if (!json || new TextEncoder().encode(json).byteLength > MAX_SCHEMA_BYTES)
      throw new Error('schema_limit');
    assertJsonBounds(schema, MAX_SCHEMA_NODES);
    assertSchema(schema, schema, new Set(), { nodes: 0 });
    assertJsonBounds(value, MAX_VALUE_NODES);
    let validator = validators.get(json);
    if (!validator) {
      if (validators.size >= 32) throw new Error('schema_limit');
      const copy = JSON.parse(json) as Schema | boolean;
      validator = new Validator(copy, schemaDraft(copy), true);
      validators.set(json, validator);
    }
    const result = validator.validate(value);
    return {
      valid: result.valid,
      errors: result.errors
        .slice(-8)
        .reverse()
        .map((error) => ({
          path: error.instanceLocation.replace(/^#/, '').slice(0, 512),
          keyword: error.keyword,
        })),
    };
  };
}

function schemaDraft(schema: Schema | boolean): SchemaDraft {
  if (typeof schema === 'boolean' || !schema.$schema) return '2020-12';
  const value = schema.$schema;
  if (value === 'https://json-schema.org/draft/2020-12/schema') return '2020-12';
  if (value === 'https://json-schema.org/draft/2019-09/schema') return '2019-09';
  if (
    value === 'http://json-schema.org/draft-07/schema#' ||
    value === 'https://json-schema.org/draft-07/schema'
  )
    return '7';
  if (value === 'http://json-schema.org/draft-04/schema#') return '4';
  throw new Error('schema_draft_unsupported');
}

function assertJsonBounds(root: unknown, maxNodes: number): void {
  const stack: { value: unknown; depth: number }[] = [{ value: root, depth: 0 }];
  let nodes = 0;
  while (stack.length) {
    const { value, depth } = stack.pop()!;
    if (++nodes > maxNodes || depth > MAX_JSON_DEPTH) throw new Error('json_limit');
    if (value && typeof value === 'object')
      for (const child of Object.values(value)) stack.push({ value: child, depth: depth + 1 });
  }
}

/** Validate schema nodes, not property names or enum/const annotation data. */
function assertSchema(
  value: unknown,
  root: unknown,
  references: Set<string>,
  budget: { nodes: number },
): void {
  if (++budget.nodes > MAX_SCHEMA_NODES) throw new Error('schema_limit');
  if (typeof value === 'boolean') return;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('schema_invalid');
  const schema = value as Record<string, unknown>;
  if (Object.keys(schema).some((key) => key.startsWith('__absolute_')))
    throw new Error('schema_keyword_unsupported');
  const types = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];
  if (
    schema.type !== undefined &&
    !(typeof schema.type === 'string'
      ? types.includes(schema.type)
      : Array.isArray(schema.type) &&
        schema.type.length > 0 &&
        schema.type.every((type) => typeof type === 'string' && types.includes(type)))
  )
    throw new Error('schema_invalid');
  for (const key of [
    'minLength',
    'maxLength',
    'minItems',
    'maxItems',
    'minProperties',
    'maxProperties',
    'minContains',
    'maxContains',
  ]) {
    const count = schema[key];
    if (count !== undefined && (typeof count !== 'number' || !Number.isInteger(count) || count < 0))
      throw new Error('schema_invalid');
  }
  if (schema.format === 'regex') throw new Error('schema_keyword_unsupported');
  for (const key of ['minimum', 'maximum', 'multipleOf']) {
    const number = schema[key];
    if (
      number !== undefined &&
      (typeof number !== 'number' ||
        !Number.isFinite(number) ||
        (key === 'multipleOf' && number <= 0))
    )
      throw new Error('schema_invalid');
  }
  for (const key of ['exclusiveMinimum', 'exclusiveMaximum']) {
    const bound = schema[key];
    if (
      bound !== undefined &&
      typeof bound !== 'boolean' &&
      (typeof bound !== 'number' || !Number.isFinite(bound))
    )
      throw new Error('schema_invalid');
  }
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== 'boolean')
    throw new Error('schema_invalid');
  if (schema.dependentRequired !== undefined) {
    const dependencies = schema.dependentRequired;
    if (
      !dependencies ||
      typeof dependencies !== 'object' ||
      Array.isArray(dependencies) ||
      !Object.values(dependencies).every(
        (names) => Array.isArray(names) && names.every((name) => typeof name === 'string'),
      )
    )
      throw new Error('schema_invalid');
  }
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) || !schema.required.every((item) => typeof item === 'string'))
  )
    throw new Error('schema_invalid');
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.length))
    throw new Error('schema_invalid');
  for (const key of [
    'pattern',
    'patternProperties',
    '$recursiveRef',
    '$dynamicRef',
    '$id',
    'id',
    '$anchor',
    '$recursiveAnchor',
    '$dynamicAnchor',
    'dependencies',
  ])
    if (Object.hasOwn(schema, key)) throw new Error('schema_keyword_unsupported');
  if (schema.$ref !== undefined) {
    const reference = schema.$ref;
    if (
      typeof reference !== 'string' ||
      !reference.startsWith('#/') ||
      references.has(reference) ||
      references.size >= 16
    )
      throw new Error('schema_reference_unsupported');
    let target = root;
    for (const token of reference.slice(2).split('/')) {
      const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
      if (!target || typeof target !== 'object' || !Object.hasOwn(target, key))
        throw new Error('schema_reference_unsupported');
      target = (target as Record<string, unknown>)[key];
    }
    references.add(reference);
    assertSchema(target, root, references, budget);
    references.delete(reference);
  }
  for (const key of ['$defs', 'definitions', 'properties', 'dependentSchemas']) {
    const map = schema[key];
    if (map === undefined) continue;
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('schema_invalid');
    for (const child of Object.values(map)) assertSchema(child, root, references, budget);
  }
  for (const key of ['allOf', 'anyOf', 'oneOf', 'prefixItems']) {
    const items = schema[key];
    if (items === undefined) continue;
    if (!Array.isArray(items) || !items.length) throw new Error('schema_invalid');
    for (const child of items) assertSchema(child, root, references, budget);
  }
  for (const key of [
    'not',
    'if',
    'then',
    'else',
    'additionalProperties',
    'unevaluatedProperties',
    'propertyNames',
    'contains',
    'additionalItems',
    'unevaluatedItems',
  ])
    if (schema[key] !== undefined) assertSchema(schema[key], root, references, budget);
  if (schema.items !== undefined) {
    const items = Array.isArray(schema.items) ? schema.items : [schema.items];
    for (const child of items) assertSchema(child, root, references, budget);
  }
}
