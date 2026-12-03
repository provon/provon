import { describe, expect, it } from 'vitest';
import { createGuardrailJsonValidator } from './json-schema.js';

const person = {
  type: 'object',
  properties: { age: { type: 'integer', minimum: 0 }, name: { type: 'string' } },
  required: ['age', 'name'],
  additionalProperties: false,
};
describe('bounded JSON Schema validation', () => {
  it('validates types, required fields and additional properties without coercion', () => {
    const validate = createGuardrailJsonValidator();
    expect(validate(person, { age: 1, name: 'Ada' }).valid).toBe(true);
    expect(validate(person, { age: '1', name: 'Ada' }).errors[0]).toEqual({
      path: '/age',
      keyword: 'type',
    });
    expect(validate(person, { age: 1 }).valid).toBe(false);
    expect(validate(person, { age: 1, name: 'Ada', extra: true }).valid).toBe(false);
  });
  it('accepts local acyclic definitions, arrays, enums and union constraints', () => {
    const validate = createGuardrailJsonValidator();
    const schema = {
      $defs: { item: { type: 'string', enum: ['a', 'b'] } },
      type: 'array',
      items: { $ref: '#/$defs/item' },
      minItems: 1,
    };
    expect(validate(schema, ['a', 'b']).valid).toBe(true);
    expect(validate(schema, ['c']).valid).toBe(false);
    expect(validate({ oneOf: [{ type: 'integer' }, { type: 'null' }] }, null).valid).toBe(true);
  });
  it('does not mistake property names for schema keywords', () => {
    expect(
      createGuardrailJsonValidator()(
        { type: 'object', properties: { pattern: { type: 'string' }, $id: { type: 'string' } } },
        { pattern: 'text', $id: 'literal' },
      ).valid,
    ).toBe(true);
  });
  it.each([
    { $ref: 'https://example.test/schema' },
    { $ref: '#' },
    { $defs: { loop: { $ref: '#/$defs/loop' } }, $ref: '#/$defs/loop' },
    { type: 'string', pattern: '(a+)+$' },
    { type: 'object', patternProperties: { '.*': { type: 'string' } } },
    { type: 'nonsense' },
    { type: 'string', minLength: -1 },
    { type: 'number', multipleOf: 0 },
    { dependentRequired: { field: 'not-an-array' } },
    { type: 'string', format: 'regex' },
    { id: 'https://example.test/schema' },
    { __absolute_ref__: 'https://example.test/schema' },
  ])('rejects unsupported or malformed schemas', (schema) => {
    expect(() => createGuardrailJsonValidator()(schema, 'a')).toThrow();
  });
  it('rejects oversized and overly deep schemas and values', () => {
    const validate = createGuardrailJsonValidator();
    expect(() => validate({ description: 'x'.repeat(32768) }, null)).toThrow();
    let deep: unknown = 'value';
    for (let i = 0; i < 40; i++) deep = [deep];
    expect(() => validate({}, deep)).toThrow();
  });
  it('does not mutate schemas or expose raw invalid values in errors', () => {
    const validate = createGuardrailJsonValidator();
    const original = JSON.stringify(person);
    const result = validate(person, { age: 'private-value', name: 'Ada' });
    expect(JSON.stringify(person)).toBe(original);
    expect(JSON.stringify(result)).not.toContain('private-value');
  });
});
