import { existsSync, readFileSync } from 'node:fs';
import { homedir as osHomedir } from 'node:os';
import path from 'node:path';
import {
  normalizeExplicitReasoningEffort,
  type AcpSessionModelInfo,
  type ExplicitReasoningEffort
} from '@fugue/protocol';
import { isRecord } from '../bridge-utils.js';

const CODEX_GENERIC_MODEL_ALIASES = new Set([
  'codex',
  'codex-cli',
  'codex-default',
  'acp:codex',
  'bridge:codex',
  'default',
  'auto'
]);

const SENSITIVE_TOML_LINE_RE = /\b(?:api[_-]?key|token|secret|password|auth|credential)\b/i;
const TOML_SECTION_RE = /^\s*\[/;
const TOML_MODEL_RE = /^\s*model\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')/;
const TOML_REASONING_EFFORT_RE =
  /^\s*model_reasoning_effort\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')/;

export interface CodexLocalCatalogResult {
  models: AcpSessionModelInfo[];
  defaultModel?: string;
  defaultReasoningEffort?: ExplicitReasoningEffort;
}

export interface ReadCodexCatalogOptions {
  codexHome?: string;
  env?: NodeJS.ProcessEnv;
  homedir?: string;
}

/**
 * Returns true when `modelId` is empty or a synthetic Codex engine placeholder alias
 * (`acp:codex`, `bridge:codex`, `codex`, `codex-default`, etc.) rather than a real model slug.
 */
export function isCodexGenericModelAlias(modelId?: string): boolean {
  const clean = modelId?.trim().toLowerCase() ?? '';
  if (!clean) {
    return true;
  }
  return (
    CODEX_GENERIC_MODEL_ALIASES.has(clean) ||
    clean.startsWith('acp:') ||
    clean.startsWith('bridge:')
  );
}

/**
 * Resolves the safe concrete model slug to pass to `codex exec -m <model>`,
 * ensuring generic engine aliases like `acp:codex` or `codex-default` are NEVER passed.
 */
export function resolveSafeCodexExecModel(params: {
  requestedModel?: string;
  configuredModel: string;
  hasExplicitConfiguredModel: boolean;
  env?: NodeJS.ProcessEnv;
}): string {
  const req = params.requestedModel?.trim();
  if (req && !isCodexGenericModelAlias(req)) {
    return req;
  }
  if (params.hasExplicitConfiguredModel && !isCodexGenericModelAlias(params.configuredModel)) {
    return params.configuredModel;
  }
  const catalogDefault = readCodexLocalModelCatalog({ env: params.env }).defaultModel;
  if (catalogDefault && !isCodexGenericModelAlias(catalogDefault)) {
    return catalogDefault;
  }
  return params.configuredModel;
}

function resolveCodexHomeDir(options?: ReadCodexCatalogOptions): string {
  const explicit = options?.codexHome?.trim();
  if (explicit) {
    return explicit;
  }
  const envHome = (options?.env ?? process.env).CODEX_HOME?.trim();
  if (envHome) {
    return envHome;
  }
  const baseHome = options?.homedir?.trim() || osHomedir();
  return path.join(baseHome, '.codex');
}

function extractEffortsList(entry: Record<string, unknown>): ExplicitReasoningEffort[] {
  const rawList =
    entry['supported_reasoning_levels'] ??
    entry['supported_reasoning_efforts'] ??
    entry['supportedReasoningEfforts'] ??
    entry['reasoning_efforts'];
  if (!Array.isArray(rawList)) {
    return [];
  }
  const seen = new Set<ExplicitReasoningEffort>();
  const out: ExplicitReasoningEffort[] = [];
  for (const item of rawList) {
    const rawVal =
      typeof item === 'string'
        ? item
        : isRecord(item)
          ? (item['effort'] ?? item['level'] ?? item['value'] ?? item['id'])
          : undefined;
    const normalized = normalizeExplicitReasoningEffort(rawVal);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

function parseModelsCacheFile(filePath: string): AcpSessionModelInfo[] {
  if (!existsSync(filePath)) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return [];
  }
  const rawModels = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed['models'])
      ? parsed['models']
      : [];

  const seen = new Set<string>();
  const out: AcpSessionModelInfo[] = [];

  for (const raw of rawModels) {
    if (!isRecord(raw)) continue;
    const visibility = typeof raw['visibility'] === 'string' ? raw['visibility'].trim().toLowerCase() : '';
    if (visibility === 'hide' || visibility === 'hidden') {
      continue;
    }

    const rawId =
      typeof raw['slug'] === 'string'
        ? raw['slug']
        : typeof raw['modelId'] === 'string'
          ? raw['modelId']
          : typeof raw['model_id'] === 'string'
            ? raw['model_id']
            : typeof raw['id'] === 'string'
              ? raw['id']
              : '';
    const modelId = rawId.trim();
    if (!modelId || seen.has(modelId) || isCodexGenericModelAlias(modelId)) {
      continue;
    }
    seen.add(modelId);

    const rawName =
      typeof raw['display_name'] === 'string'
        ? raw['display_name']
        : typeof raw['displayName'] === 'string'
          ? raw['displayName']
          : typeof raw['name'] === 'string'
            ? raw['name']
            : modelId;
    const name = rawName.trim() || modelId;
    const description =
      typeof raw['description'] === 'string' && raw['description'].trim().length > 0
        ? raw['description'].trim()
        : undefined;

    const supportedReasoningEfforts = extractEffortsList(raw);
    const defaultReasoningEffort = normalizeExplicitReasoningEffort(
      raw['default_reasoning_level'] ??
        raw['default_reasoning_effort'] ??
        raw['defaultReasoningEffort']
    );

    out.push({
      modelId,
      name,
      ...(description !== undefined ? { description } : {}),
      ...(supportedReasoningEfforts.length > 0 ? { supportedReasoningEfforts } : {}),
      ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
    });
  }

  return out;
}

function parseTopLevelCodexConfigToml(filePath: string): {
  defaultModel?: string;
  defaultReasoningEffort?: ExplicitReasoningEffort;
} {
  if (!existsSync(filePath)) {
    return {};
  }
  let content: string;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch {
    return {};
  }

  let defaultModel: string | undefined;
  let defaultReasoningEffort: ExplicitReasoningEffort | undefined;

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    if (TOML_SECTION_RE.test(trimmed)) {
      // Only inspect top-level non-sensitive keys; stop once sub-tables begin.
      break;
    }
    if (SENSITIVE_TOML_LINE_RE.test(trimmed)) {
      continue;
    }
    if (defaultModel === undefined) {
      const m = TOML_MODEL_RE.exec(trimmed);
      const val = (m?.[1] ?? m?.[2] ?? '').trim();
      if (val && !isCodexGenericModelAlias(val)) {
        defaultModel = val;
      }
    }
    if (defaultReasoningEffort === undefined) {
      const e = TOML_REASONING_EFFORT_RE.exec(trimmed);
      const val = (e?.[1] ?? e?.[2] ?? '').trim();
      const norm = normalizeExplicitReasoningEffort(val);
      if (norm) {
        defaultReasoningEffort = norm;
      }
    }
  }

  return {
    ...(defaultModel !== undefined ? { defaultModel } : {}),
    ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
  };
}

/**
 * Reads ONLY non-sensitive local Codex CLI metadata (`models_cache.json` and top-level
 * `model` / `model_reasoning_effort` in `config.toml`). Strictly NEVER reads `auth.json`
 * or any credential/token/secret lines.
 */
export function readCodexLocalModelCatalog(
  options?: ReadCodexCatalogOptions
): CodexLocalCatalogResult {
  const codexHome = resolveCodexHomeDir(options);
  const models = parseModelsCacheFile(path.join(codexHome, 'models_cache.json'));
  const toml = parseTopLevelCodexConfigToml(path.join(codexHome, 'config.toml'));

  const resolvedDefaultModel = toml.defaultModel ?? models[0]?.modelId;
  return {
    models,
    ...(resolvedDefaultModel !== undefined ? { defaultModel: resolvedDefaultModel } : {}),
    ...(toml.defaultReasoningEffort !== undefined
      ? { defaultReasoningEffort: toml.defaultReasoningEffort }
      : {})
  };
}
