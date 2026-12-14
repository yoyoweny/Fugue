import type { ProviderDialect, ToolDefinition } from '@consumagent/protocol';

type JsonObject = Record<string, unknown>;

interface DialectSanitizationRules {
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

function getDialectRules(dialect: ProviderDialect): DialectSanitizationRules {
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

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compareKeys(a: string, b: string): number {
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

function lookupLocalRef(root: JsonObject, ref: string): JsonObject | undefined {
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

function isNullSchema(node: unknown): boolean {
  if (!isPlainObject(node)) {
    return false;
  }
  return node.type === 'null';
}

function mergeAllOfBranches(
  branches: readonly unknown[],
  root: JsonObject,
  rules: DialectSanitizationRules,
  seenRefs: ReadonlySet<string>
): JsonObject {
  const merged: JsonObject = {};
  const mergedProperties: JsonObject = {};
  const mergedRequired = new Set<string>();
  const descriptions: string[] = [];

  for (const branch of branches) {
    if (!isPlainObject(branch)) {
      continue;
    }
    const clean = sanitizeSchemaNode(branch, root, rules, seenRefs);
    if (typeof clean.description === 'string' && clean.description.length > 0) {
      descriptions.push(clean.description);
    }
    if (isPlainObject(clean.properties)) {
      for (const [propKey, propVal] of Object.entries(clean.properties)) {
        mergedProperties[propKey] = propVal;
      }
    }
    if (Array.isArray(clean.required)) {
      for (const req of clean.required) {
        if (typeof req === 'string') {
          mergedRequired.add(req);
        }
      }
    }
    for (const [k, v] of Object.entries(clean)) {
      if (k !== 'properties' && k !== 'required' && k !== 'description' && !(k in merged)) {
        merged[k] = v;
      }
    }
  }

  if (Object.keys(mergedProperties).length > 0) {
    merged.type = merged.type ?? 'object';
    merged.properties = mergedProperties;
  }
  if (mergedRequired.size > 0) {
    merged.required = Array.from(mergedRequired).sort(compareKeys);
  }
  if (descriptions.length > 0) {
    merged.description = descriptions.join(' ');
  }
  return merged;
}

function flattenUnionBranches(
  branches: readonly unknown[],
  parentDescription: unknown,
  root: JsonObject,
  rules: DialectSanitizationRules,
  seenRefs: ReadonlySet<string>
): JsonObject {
  const sanitizedBranches: JsonObject[] = [];
  for (const branch of branches) {
    if (!isPlainObject(branch) || isNullSchema(branch)) {
      continue;
    }
    sanitizedBranches.push(sanitizeSchemaNode(branch, root, rules, seenRefs));
  }

  const firstBranch = sanitizedBranches[0];
  if (!firstBranch) {
    const fallback: JsonObject = { type: 'string' };
    if (typeof parentDescription === 'string' && parentDescription.length > 0) {
      fallback.description = parentDescription;
    }
    return fallback;
  }

  if (sanitizedBranches.length === 1) {
    const single: JsonObject = { ...firstBranch };
    if (
      typeof parentDescription === 'string' &&
      parentDescription.length > 0 &&
      typeof single.description !== 'string'
    ) {
      single.description = parentDescription;
    }
    return single;
  }

  // If all branches are single-type enum/const values of the same primitive type, merge into one enum.
  const firstType = firstBranch.type;
  const allSameEnumType =
    typeof firstType === 'string' &&
    sanitizedBranches.every(
      (branch) => branch.type === firstType && Array.isArray(branch.enum) && branch.enum.length > 0
    );

  if (allSameEnumType) {
    const enumValues: unknown[] = [];
    for (const branch of sanitizedBranches) {
      const values = branch.enum as unknown[];
      for (const value of values) {
        if (!enumValues.some((existing) => Object.is(existing, value))) {
          enumValues.push(value);
        }
      }
    }
    const mergedEnum: JsonObject = {
      type: firstType,
      enum: enumValues
    };
    if (typeof parentDescription === 'string' && parentDescription.length > 0) {
      mergedEnum.description = parentDescription;
    }
    return mergedEnum;
  }

  // Fallback: select the first non-null branch and annotate alternative types in description.
  const primary: JsonObject = { ...firstBranch };
  const altTypes = Array.from(
    new Set(
      sanitizedBranches
        .map((branch) => (typeof branch.type === 'string' ? branch.type : undefined))
        .filter((type): type is string => type !== undefined)
    )
  );
  const descParts: string[] = [];
  if (typeof parentDescription === 'string' && parentDescription.length > 0) {
    descParts.push(parentDescription);
  } else if (typeof primary.description === 'string' && primary.description.length > 0) {
    descParts.push(primary.description);
  }
  if (altTypes.length > 1) {
    descParts.push(`(accepted types: ${altTypes.join(' | ')})`);
  }
  if (descParts.length > 0) {
    primary.description = descParts.join(' ');
  }
  return primary;
}

function sanitizeSchemaNode(
  node: JsonObject,
  root: JsonObject,
  rules: DialectSanitizationRules,
  seenRefs: ReadonlySet<string>
): JsonObject {
  // 1. Resolve local $ref safely with cycle detection
  if (typeof node.$ref === 'string') {
    const ref = node.$ref;
    if (seenRefs.has(ref)) {
      const cyclicFallback: JsonObject = { type: 'object' };
      if (typeof node.description === 'string' && node.description.length > 0) {
        cyclicFallback.description = node.description;
      }
      return cyclicFallback;
    }
    const target = lookupLocalRef(root, ref);
    if (target) {
      const nextSeen = new Set(seenRefs);
      nextSeen.add(ref);
      const resolved = sanitizeSchemaNode(target, root, rules, nextSeen);
      if (typeof node.description === 'string' && node.description.length > 0) {
        resolved.description = node.description;
      }
      return resolved;
    }
    // Unresolvable external/unknown $ref: drop $ref and degrade gracefully
    const degraded: JsonObject = { type: 'object' };
    if (typeof node.description === 'string' && node.description.length > 0) {
      degraded.description = node.description;
    }
    return degraded;
  }

  // 2. Merge allOf branches when present
  let working: JsonObject = node;
  if (Array.isArray(node.allOf)) {
    const merged = mergeAllOfBranches(node.allOf, root, rules, seenRefs);
    const rest: JsonObject = {};
    for (const [k, v] of Object.entries(node)) {
      if (k !== 'allOf') {
        rest[k] = v;
      }
    }
    working = { ...merged, ...rest };
  }

  // 3. Flatten anyOf / oneOf when dialect requires union degradation
  if (rules.flattenUnions) {
    const unionList = Array.isArray(working.anyOf)
      ? working.anyOf
      : Array.isArray(working.oneOf)
        ? working.oneOf
        : undefined;
    if (unionList) {
      const flattened = flattenUnionBranches(
        unionList,
        working.description,
        root,
        rules,
        seenRefs
      );
      const rest: JsonObject = {};
      for (const [k, v] of Object.entries(working)) {
        if (k !== 'anyOf' && k !== 'oneOf' && k !== 'description') {
          rest[k] = v;
        }
      }
      const sanitizedRest =
        Object.keys(rest).length > 0 ? sanitizeSchemaNode(rest, root, rules, seenRefs) : {};
      return canonicalizeJsonValue({ ...sanitizedRest, ...flattened }) as JsonObject;
    }
  }

  const out: JsonObject = {};
  const keys = Object.keys(working).sort(compareKeys);

  for (const key of keys) {
    const value = working[key];
    if (value === undefined || key === '$ref') {
      continue;
    }
    if (rules.stripKeywords.has(key)) {
      continue;
    }
    if (key === 'additionalProperties' && rules.stripAdditionalProperties) {
      continue;
    }
    if (key === 'default' && rules.stripDefault) {
      continue;
    }

    // Normalize JSON Schema `const` to universally supported single-item `enum`
    if (key === 'const') {
      out.enum = [canonicalizeJsonValue(value)];
      if (out.type === undefined && working.type === undefined) {
        const inferredType = inferPrimitiveJsonType(value);
        if (inferredType) {
          out.type = inferredType;
        }
      }
      continue;
    }

    // Normalize array-form nullable `type: ['string', 'null']` -> `'string'`
    if (key === 'type' && Array.isArray(value)) {
      const nonNullTypes = value.filter(
        (item): item is string => typeof item === 'string' && item !== 'null'
      );
      if (nonNullTypes.length > 0) {
        out.type = nonNullTypes[0];
      }
      continue;
    }

    if (key === 'properties' && isPlainObject(value)) {
      const sanitizedProps: JsonObject = {};
      for (const propName of Object.keys(value).sort(compareKeys)) {
        const propSchema = value[propName];
        if (isPlainObject(propSchema)) {
          sanitizedProps[propName] = sanitizeSchemaNode(propSchema, root, rules, seenRefs);
        } else if (propSchema !== undefined) {
          sanitizedProps[propName] = canonicalizeJsonValue(propSchema);
        }
      }
      out.properties = sanitizedProps;
      continue;
    }

    if (key === 'items') {
      if (isPlainObject(value)) {
        out.items = sanitizeSchemaNode(value, root, rules, seenRefs);
      } else if (Array.isArray(value)) {
        out.items = value.map((item) =>
          isPlainObject(item)
            ? sanitizeSchemaNode(item, root, rules, seenRefs)
            : canonicalizeJsonValue(item)
        );
      }
      continue;
    }

    if ((key === 'anyOf' || key === 'oneOf') && Array.isArray(value)) {
      out[key] = value.map((branch) =>
        isPlainObject(branch)
          ? sanitizeSchemaNode(branch, root, rules, seenRefs)
          : canonicalizeJsonValue(branch)
      );
      continue;
    }

    if (key === 'required' && Array.isArray(value)) {
      const uniqueRequired = Array.from(
        new Set(value.filter((item): item is string => typeof item === 'string'))
      ).sort(compareKeys);
      out.required = uniqueRequired;
      continue;
    }

    if (key === 'additionalProperties' && isPlainObject(value)) {
      out.additionalProperties = sanitizeSchemaNode(value, root, rules, seenRefs);
      continue;
    }

    out[key] = canonicalizeJsonValue(value);
  }

  return canonicalizeJsonValue(out) as JsonObject;
}

function inferPrimitiveJsonType(value: unknown): string | undefined {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (Array.isArray(value)) return 'array';
  if (isPlainObject(value)) return 'object';
  return undefined;
}

/**
 * Sanitizes and deterministically key-sorts a single tool JSON Schema for a target dialect.
 */
export function sanitizeJsonSchema(
  schema: Record<string, unknown>,
  dialect: ProviderDialect
): Record<string, unknown> {
  const rules = getDialectRules(dialect);
  const sanitized = sanitizeSchemaNode(schema, schema, rules, new Set<string>());

  if (sanitized.type === undefined) {
    sanitized.type = 'object';
  }
  if (sanitized.type === 'object' && sanitized.properties === undefined) {
    sanitized.properties = {};
  }

  return canonicalizeJsonValue(sanitized) as Record<string, unknown>;
}

/**
 * Normalizes a list of tool definitions for a specific provider dialect:
 * - Resolves/degrades unsupported JSON Schema constructs (`$ref`, `anyOf`, `additionalProperties`, etc.)
 * - Recursively sorts all object keys deterministically to prevent prompt-cache invalidation
 * - Never mutates input tool definitions
 */
export function sanitizeToolSchemas(
  tools: readonly ToolDefinition[],
  dialect: ProviderDialect
): ToolDefinition[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: sanitizeJsonSchema(tool.inputSchema, dialect),
    defaultPermission: tool.defaultPermission,
    readOnly: tool.readOnly
  }));
}
