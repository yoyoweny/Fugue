import type { ProviderDialect } from '@fugue/protocol';

export type JsonObject = Record<string, unknown>;

export interface DialectSanitizationRules {
  stripAdditionalProperties: boolean;
  stripDefault: boolean;
  flattenUnions: boolean;
  stripKeywords: ReadonlySet<string>;
}

const COMMON_META_KEYWORDS = [
  '$schema',
  '$id',
  '$comment',
  '$defs',
  'definitions',
  '$vocabulary',
  '$anchor',
  '$dynamicRef',
  '$dynamicAnchor',
  'examples'
];

const STRICT_COMPAT_STRIP_KEYWORDS = new Set<string>([
  ...COMMON_META_KEYWORDS,
  'additionalProperties',
  'patternProperties',
  'unevaluatedProperties',
  'unevaluatedItems',
  'propertyNames',
  'dependentRequired',
  'dependentSchemas',
  'dependencies',
  'if',
  'then',
  'else',
  'not',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minProperties',
  'maxProperties',
  'uniqueItems',
  'contentEncoding',
  'contentMediaType',
  'readOnly',
  'writeOnly',
  'deprecated'
]);

const GEMINI_STRIP_KEYWORDS = new Set<string>([
  ...STRICT_COMPAT_STRIP_KEYWORDS,
  'default',
  'title'
]);

const STANDARD_STRIP_KEYWORDS = new Set<string>([
  ...COMMON_META_KEYWORDS,
  'unevaluatedProperties',
  'unevaluatedItems',
  'dependentSchemas'
]);

export function getDialectRules(dialect: ProviderDialect): DialectSanitizationRules {
  switch (dialect) {
    case 'gemini-native':
      return {
        stripAdditionalProperties: true,
        stripDefault: true,
        flattenUnions: true,
        stripKeywords: GEMINI_STRIP_KEYWORDS
      };
    case 'deepseek-reasoning':
    case 'qwen-compatible':
    case 'glm-compatible':
    case 'minimax-compatible':
      return {
        stripAdditionalProperties: true,
        stripDefault: false,
        flattenUnions: true,
        stripKeywords: STRICT_COMPAT_STRIP_KEYWORDS
      };
    case 'openai-standard':
    case 'anthropic-messages':
      return {
        stripAdditionalProperties: false,
        stripDefault: false,
        flattenUnions: false,
        stripKeywords: STANDARD_STRIP_KEYWORDS
      };
  }
}

export function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Recursively sorts all plain-object keys in deterministic UTF-16 code-unit order
 * so `JSON.stringify` produces byte-identical payloads for prompt-cache stability.
 */
export function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  if (!isPlainObject(value)) {
    return value;
  }

  const sorted: JsonObject = {};
  const keys = Object.keys(value).sort(compareKeys);
  for (const key of keys) {
    const entry = value[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeJsonValue(entry);
    }
  }
  return sorted;
}

export function lookupLocalRef(root: JsonObject, ref: string): JsonObject | undefined {
  if (!ref.startsWith('#/')) {
    return undefined;
  }
  const segments = ref
    .slice(2)
    .split('/')
    .map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'));

  let current: unknown = root;
  for (const segment of segments) {
    if (!isPlainObject(current)) {
      return undefined;
    }
    current = current[segment];
  }
  return isPlainObject(current) ? current : undefined;
}

export function isNullSchema(node: unknown): boolean {
  if (!isPlainObject(node)) {
    return false;
  }
  return node.type === 'null';
}

export function inferPrimitiveJsonType(value: unknown): string | undefined {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (Array.isArray(value)) return 'array';
  if (isPlainObject(value)) return 'object';
  return undefined;
}
