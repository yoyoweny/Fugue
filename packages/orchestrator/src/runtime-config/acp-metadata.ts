import { isGenericEngineModelAlias } from '@fugue/client-core';
import {
  normalizeExplicitReasoningEffort,
  type AcpSessionConfigOption,
  type AcpSessionModelInfo,
  type ExplicitReasoningEffort
} from '@fugue/protocol';
import type { StoredAcpAgentConfig } from './types.js';

const MAX_STORED_ACP_MODELS = 200;
const MAX_STORED_ACP_CONFIG_OPTIONS = 32;

export interface StoredAcpProbeMetadataPatch {
  models?: AcpSessionModelInfo[];
  configOptions?: AcpSessionConfigOption[];
  defaultModel?: string;
}

export function cloneAcpSessionModels(
  models?: readonly AcpSessionModelInfo[]
): AcpSessionModelInfo[] | undefined {
  if (!models || models.length === 0) {
    return undefined;
  }
  return models.map((item) => ({
    modelId: item.modelId,
    ...(item.name !== undefined ? { name: item.name } : {}),
    ...(item.description !== undefined ? { description: item.description } : {}),
    ...(item.supportedReasoningEfforts && item.supportedReasoningEfforts.length > 0
      ? { supportedReasoningEfforts: [...item.supportedReasoningEfforts] }
      : {}),
    ...(item.defaultReasoningEffort !== undefined
      ? { defaultReasoningEffort: item.defaultReasoningEffort }
      : {})
  }));
}

export function cloneAcpSessionConfigOptions(
  opts?: readonly AcpSessionConfigOption[]
): AcpSessionConfigOption[] | undefined {
  if (!opts || opts.length === 0) {
    return undefined;
  }
  return opts.map((opt) => ({
    id: opt.id,
    name: opt.name,
    ...(opt.description !== undefined ? { description: opt.description } : {}),
    ...(opt.category !== undefined ? { category: opt.category } : {}),
    ...(opt.type !== undefined ? { type: opt.type } : {}),
    currentValue: opt.currentValue,
    options: opt.options.map((choice) => ({
      value: choice.value,
      name: choice.name,
      ...(choice.description !== undefined ? { description: choice.description } : {})
    }))
  }));
}

export function sanitizeStoredAcpModels(raw: unknown): AcpSessionModelInfo[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const seen = new Set<string>();
  const out: AcpSessionModelInfo[] = [];
  for (const item of raw) {
    if (out.length >= MAX_STORED_ACP_MODELS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const modelId = typeof rec.modelId === 'string' ? rec.modelId.trim() : '';
    if (!modelId || seen.has(modelId)) continue;
    seen.add(modelId);

    const name =
      typeof rec.name === 'string' && rec.name.trim().length > 0 ? rec.name.trim() : undefined;
    const description =
      typeof rec.description === 'string' && rec.description.trim().length > 0
        ? rec.description.trim().slice(0, 400)
        : undefined;

    let supportedReasoningEfforts: ExplicitReasoningEffort[] | undefined;
    if (Array.isArray(rec.supportedReasoningEfforts)) {
      const seenEfforts = new Set<ExplicitReasoningEffort>();
      const efforts: ExplicitReasoningEffort[] = [];
      for (const rawEffort of rec.supportedReasoningEfforts) {
        const norm = normalizeExplicitReasoningEffort(rawEffort);
        if (norm && !seenEfforts.has(norm)) {
          seenEfforts.add(norm);
          efforts.push(norm);
        }
      }
      if (efforts.length > 0) {
        supportedReasoningEfforts = efforts;
      }
    }
    const defaultReasoningEffort = normalizeExplicitReasoningEffort(rec.defaultReasoningEffort);

    out.push({
      modelId,
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(supportedReasoningEfforts !== undefined ? { supportedReasoningEfforts } : {}),
      ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
    });
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizeStoredAcpConfigOptions(
  raw: unknown
): AcpSessionConfigOption[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const seen = new Set<string>();
  const out: AcpSessionConfigOption[] = [];
  for (const item of raw) {
    if (out.length >= MAX_STORED_ACP_CONFIG_OPTIONS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    const currentValue = typeof rec.currentValue === 'string' ? rec.currentValue.trim() : '';
    if (!id || !name || seen.has(id) || !Array.isArray(rec.options)) continue;

    const options = rec.options
      .filter(
        (c): c is { value: string; name: string; description?: string } =>
          Boolean(c) &&
          typeof c === 'object' &&
          !Array.isArray(c) &&
          typeof (c as Record<string, unknown>).value === 'string' &&
          typeof (c as Record<string, unknown>).name === 'string'
      )
      .map((c) => ({
        value: c.value.trim(),
        name: c.name.trim(),
        ...(typeof c.description === 'string' && c.description.trim().length > 0
          ? { description: c.description.trim().slice(0, 200) }
          : {})
      }))
      .filter((c) => c.value.length > 0 && c.name.length > 0);
    if (options.length === 0) continue;

    seen.add(id);
    out.push({
      id,
      name,
      ...(typeof rec.description === 'string' && rec.description.trim().length > 0
        ? { description: rec.description.trim().slice(0, 300) }
        : {}),
      ...(typeof rec.category === 'string' && rec.category.trim().length > 0
        ? { category: rec.category.trim() }
        : {}),
      ...(typeof rec.type === 'string' && rec.type.trim().length > 0 ? { type: rec.type.trim() } : {}),
      currentValue: currentValue || options[0]!.value,
      options
    });
  }
  return out.length > 0 ? out : undefined;
}

export function applyDiscoveredMetadataToStoredAcpAgent(
  target: StoredAcpAgentConfig,
  discovered?: StoredAcpProbeMetadataPatch
): void {
  if (!discovered) {
    return;
  }
  const models = sanitizeStoredAcpModels(discovered.models);
  if (models && models.length > 0) {
    target.discoveredModels = models;
  }
  const configOptions = sanitizeStoredAcpConfigOptions(discovered.configOptions);
  if (configOptions && configOptions.length > 0) {
    target.discoveredConfigOptions = configOptions;
  }
  const candidateDefault = discovered.defaultModel?.trim();
  if (
    candidateDefault &&
    !isGenericEngineModelAlias(target.engineType, candidateDefault) &&
    (!target.defaultModel || isGenericEngineModelAlias(target.engineType, target.defaultModel))
  ) {
    target.defaultModel = candidateDefault;
  }
}
