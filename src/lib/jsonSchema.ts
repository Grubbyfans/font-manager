/**
 * 不依赖 eval / new Function 的 JSON Schema（Draft 2020-12 常用子集）解释器。
 *
 * 浏览器端 CSP 为 script-src 'self'，禁止 unsafe-eval，Ajv 的运行时动态编译会触发 CSP 报错。
 * 这里直接解释执行 schema，支持 manifest.schema.json 及其本地扩展用到的关键字：
 * $ref / $defs、type、const、enum、required、properties、additionalProperties、items、
 * minItems / maxItems、minimum / maximum、minLength / maxLength、pattern、
 * allOf / anyOf / oneOf / not / if-then-else。
 */

export interface JsonSchemaError {
  /** JSON Pointer 形式的实例路径，根节点为空字符串。 */
  instancePath: string;
  message: string;
}

type Schema = Record<string, unknown> | boolean;

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a && b && typeof a === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
      const other = b as unknown[];
      return a.length === other.length && a.every((item, idx) => deepEqual(item, other[idx]));
    }
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const aKeys = Object.keys(ao);
    const bKeys = Object.keys(bo);
    return aKeys.length === bKeys.length && aKeys.every((key) => Object.prototype.hasOwnProperty.call(bo, key) && deepEqual(ao[key], bo[key]));
  }
  return false;
}

function matchesType(type: string, data: unknown): boolean {
  switch (type) {
    case 'object':
      return typeof data === 'object' && data !== null && !Array.isArray(data);
    case 'array':
      return Array.isArray(data);
    case 'string':
      return typeof data === 'string';
    case 'number':
      return typeof data === 'number' && Number.isFinite(data);
    case 'integer':
      return typeof data === 'number' && Number.isInteger(data);
    case 'boolean':
      return typeof data === 'boolean';
    case 'null':
      return data === null;
    default:
      return false;
  }
}

function resolvePointer(root: Record<string, unknown>, ref: string): Schema {
  if (!ref.startsWith('#')) throw new Error(`仅支持本地 $ref：${ref}`);
  const pointer = ref.slice(1);
  if (!pointer) return root;
  if (!pointer.startsWith('/')) throw new Error(`无法解析 $ref：${ref}`);
  let node: unknown = root;
  for (const raw of pointer.split('/').slice(1)) {
    const key = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
    if (node && typeof node === 'object' && !Array.isArray(node) && key in (node as Record<string, unknown>)) {
      node = (node as Record<string, unknown>)[key];
    } else {
      throw new Error(`无法解析 $ref：${ref}`);
    }
  }
  if (typeof node !== 'object' || node === null || Array.isArray(node)) {
    if (typeof node !== 'boolean') throw new Error(`$ref 目标不是合法 Schema：${ref}`);
  }
  return node as Schema;
}

const regexCache = new Map<string, RegExp>();

function getRegex(pattern: string): RegExp {
  let regex = regexCache.get(pattern);
  if (!regex) {
    try {
      regex = new RegExp(pattern);
    } catch (err) {
      throw new Error(`Schema pattern 不是合法正则：${pattern}（${(err as Error).message}）`);
    }
    regexCache.set(pattern, regex);
  }
  return regex;
}

const MAX_ERRORS = 200;

function validateNode(
  root: Record<string, unknown>,
  schema: Schema,
  data: unknown,
  path: string,
  errors: JsonSchemaError[],
  depth: number,
): void {
  if (errors.length >= MAX_ERRORS) return;
  if (depth > 100) throw new Error('Schema 嵌套过深');
  if (schema === true) return;
  if (schema === false) {
    errors.push({ instancePath: path, message: '不允许出现该值（schema 为 false）' });
    return;
  }
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
    throw new Error('Schema 节点必须是对象或布尔值');
  }

  if (typeof schema.$ref === 'string') {
    validateNode(root, resolvePointer(root, schema.$ref), data, path, errors, depth + 1);
    if (errors.length >= MAX_ERRORS) return;
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type.filter((t): t is string => typeof t === 'string') : [schema.type];
    const ok = types.some((type) => typeof type === 'string' && matchesType(type, data));
    if (!ok) {
      errors.push({ instancePath: path, message: `must be ${types.join(',')}` });
      return;
    }
  }

  if ('const' in schema && !deepEqual(data, schema.const)) {
    errors.push({ instancePath: path, message: `must be equal to constant ${JSON.stringify(schema.const)}` });
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((value) => deepEqual(data, value))) {
    errors.push({ instancePath: path, message: 'must be equal to one of the allowed values' });
  }

  if (typeof data === 'string') {
    if (typeof schema.minLength === 'number' && data.length < schema.minLength) {
      errors.push({ instancePath: path, message: `must NOT have fewer than ${schema.minLength} characters` });
    }
    if (typeof schema.maxLength === 'number' && data.length > schema.maxLength) {
      errors.push({ instancePath: path, message: `must NOT have more than ${schema.maxLength} characters` });
    }
    if (typeof schema.pattern === 'string' && !getRegex(schema.pattern).test(data)) {
      errors.push({ instancePath: path, message: `must match pattern "${schema.pattern}"` });
    }
  }

  if (typeof data === 'number') {
    if (typeof schema.minimum === 'number' && data < schema.minimum) {
      errors.push({ instancePath: path, message: `must be >= ${schema.minimum}` });
    }
    if (typeof schema.maximum === 'number' && data > schema.maximum) {
      errors.push({ instancePath: path, message: `must be <= ${schema.maximum}` });
    }
    if (typeof schema.exclusiveMinimum === 'number' && data <= schema.exclusiveMinimum) {
      errors.push({ instancePath: path, message: `must be > ${schema.exclusiveMinimum}` });
    }
    if (typeof schema.exclusiveMaximum === 'number' && data >= schema.exclusiveMaximum) {
      errors.push({ instancePath: path, message: `must be < ${schema.exclusiveMaximum}` });
    }
  }

  if (Array.isArray(data)) {
    if (typeof schema.minItems === 'number' && data.length < schema.minItems) {
      errors.push({ instancePath: path, message: `must NOT have fewer than ${schema.minItems} items` });
    }
    if (typeof schema.maxItems === 'number' && data.length > schema.maxItems) {
      errors.push({ instancePath: path, message: `must NOT have more than ${schema.maxItems} items` });
    }
    if (Array.isArray(schema.items)) {
      schema.items.forEach((itemSchema, idx) => {
        if (idx < data.length) {
          validateNode(root, itemSchema as Schema, data[idx], `${path}/${idx}`, errors, depth + 1);
        }
      });
    } else if (schema.items !== undefined) {
      data.forEach((item, idx) => {
        validateNode(root, schema.items as Schema, item, `${path}/${idx}`, errors, depth + 1);
      });
    }
  }

  if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    const properties =
      schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
        ? (schema.properties as Record<string, Schema>)
        : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === 'string' && !Object.prototype.hasOwnProperty.call(obj, key)) {
          errors.push({ instancePath: `${path}/${key}`, message: `must have required property '${key}'` });
        }
      }
    }
    for (const [key, propSchema] of Object.entries(properties)) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        validateNode(root, propSchema, obj[key], `${path}/${key}`, errors, depth + 1);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) {
          errors.push({ instancePath: `${path}/${key}`, message: `must NOT have additional property '${key}'` });
        }
      }
    } else if (schema.additionalProperties !== undefined && schema.additionalProperties !== true) {
      for (const key of Object.keys(obj)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) {
          validateNode(root, schema.additionalProperties as Schema, obj[key], `${path}/${key}`, errors, depth + 1);
        }
      }
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      validateNode(root, sub as Schema, data, path, errors, depth + 1);
    }
  }

  if (Array.isArray(schema.anyOf)) {
    const matched = schema.anyOf.some((sub) => {
      const branchErrors: JsonSchemaError[] = [];
      validateNode(root, sub as Schema, data, path, branchErrors, depth + 1);
      return branchErrors.length === 0;
    });
    if (!matched) errors.push({ instancePath: path, message: 'must match a schema in anyOf' });
  }

  if (Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter((sub) => {
      const branchErrors: JsonSchemaError[] = [];
      validateNode(root, sub as Schema, data, path, branchErrors, depth + 1);
      return branchErrors.length === 0;
    }).length;
    if (matches !== 1) errors.push({ instancePath: path, message: 'must match exactly one schema in oneOf' });
  }

  if (schema.not !== undefined) {
    const notErrors: JsonSchemaError[] = [];
    validateNode(root, schema.not as Schema, data, path, notErrors, depth + 1);
    if (notErrors.length === 0) errors.push({ instancePath: path, message: 'must NOT be valid' });
  }

  if (schema.if !== undefined) {
    const ifErrors: JsonSchemaError[] = [];
    validateNode(root, schema.if as Schema, data, path, ifErrors, depth + 1);
    if (ifErrors.length === 0) {
      if (schema.then !== undefined) validateNode(root, schema.then as Schema, data, path, errors, depth + 1);
    } else if (schema.else !== undefined) {
      validateNode(root, schema.else as Schema, data, path, errors, depth + 1);
    }
  }
}

/** 按 JSON Schema 解释校验数据，返回全部错误（最多 200 条）。schema 本身不合法时抛出异常。 */
export function validateJsonSchema(schema: Record<string, unknown>, data: unknown): JsonSchemaError[] {
  const errors: JsonSchemaError[] = [];
  validateNode(schema, schema as Schema, data, '', errors, 0);
  return errors;
}
