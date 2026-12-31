import { describe, expect, it } from 'vitest';
import { validateJsonSchema } from '../lib/jsonSchema';

describe('无 eval 的 JSON Schema 解释器', () => {
  it('支持 $defs/$ref、required、additionalProperties、pattern、enum、minLength', () => {
    const schema = {
      $defs: {
        item: {
          type: 'object',
          required: ['name'],
          additionalProperties: false,
          properties: {
            name: { type: 'string', minLength: 2, pattern: '^[a-z]+$' },
            kind: { type: 'string', enum: ['a', 'b'] },
          },
        },
      },
      type: 'object',
      required: ['items'],
      properties: {
        items: { type: 'array', minItems: 1, items: { $ref: '#/$defs/item' } },
      },
    };

    expect(validateJsonSchema(schema, { items: [{ name: 'ab', kind: 'a' }] })).toEqual([]);

    const errors = validateJsonSchema(schema, { items: [{ name: 'A', kind: 'c', extra: 1 }] });
    const messages = errors.map((e) => `${e.instancePath} ${e.message}`);
    expect(messages.some((m) => m.includes('/items/0/name') && m.includes('pattern'))).toBe(true);
    expect(messages.some((m) => m.includes('/items/0/kind') && m.includes('allowed values'))).toBe(true);
    expect(messages.some((m) => m.includes('/items/0/extra') && m.includes('additional property'))).toBe(true);
  });

  it('支持 if/then/else 与 not/anyOf（可变字体字段约束）', () => {
    const schema = {
      type: 'object',
      properties: { variable: { type: 'boolean' } },
      allOf: [
        {
          if: { properties: { variable: { const: true } }, required: ['variable'] },
          then: { required: ['defaultWeight', 'axes'] },
          else: { not: { anyOf: [{ required: ['defaultWeight'] }, { required: ['axes'] }] } },
        },
      ],
    };

    expect(validateJsonSchema(schema, { variable: true, defaultWeight: 400, axes: [] })).toEqual([]);
    expect(validateJsonSchema(schema, { variable: true })).toHaveLength(2);
    expect(validateJsonSchema(schema, { variable: false })).toEqual([]);
    expect(validateJsonSchema(schema, { variable: false, defaultWeight: 400 })).toHaveLength(1);
  });

  it('Schema 自身非法时抛出可读错误', () => {
    expect(() => validateJsonSchema({ $ref: '#/$defs/missing' }, {})).toThrow(/无法解析 \$ref/);
    expect(() => validateJsonSchema({ type: 'string', pattern: '[' }, 'x')).toThrow(/不是合法正则/);
  });
});
