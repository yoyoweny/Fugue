import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelProfile } from '@fugue/protocol';

export function computePercentile(
  samplesMs: readonly number[],
  percentile: number
): number {
  if (samplesMs.length === 0) {
    return 0;
  }
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const clamped = Math.min(100, Math.max(0, percentile));
  const rank = Math.ceil((clamped / 100) * sorted.length) - 1;
  const idx = Math.min(sorted.length - 1, Math.max(0, rank));
  return Number(sorted[idx]!.toFixed(4));
}

export async function withTempEvalDir<T>(
  prefix: string,
  fn: (dir: string) => Promise<T>
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function buildEvalModelProfile(
  id: string,
  effectiveContextLimit: number,
  maxOutputTokens = 2_048
): ModelProfile {
  return {
    id,
    displayName: id,
    provider: 'openai-compat',
    providerId: 'openai',
    dialect: 'openai-standard',
    maxContextWindow: Math.max(effectiveContextLimit, 256_000),
    effectiveContextLimit,
    maxOutputTokens,
    capabilities: {
      tools: true,
      thinking: false,
      vision: true,
      promptCaching: true,
      thinkingSupport: 'none'
    },
    trustDomain: 'private_local'
  };
}
