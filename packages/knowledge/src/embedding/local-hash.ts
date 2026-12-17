import {
  EmbeddingProviderError,
  l2Normalize,
  type EmbeddingProvider
} from './types.js';

export interface HashEmbeddingProviderOptions {
  modelId?: string;
  dimensions?: number;
  /**
   * Optional synonym clusters mapped to shared latent concept buckets.
   * Useful for deterministic offline tests verifying semantic (non-lexical) recall & RRF fusion.
   */
  synonymGroups?: ReadonlyArray<readonly string[]>;
}

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Pure-memory, zero-network deterministic hash-projection embedding provider.
 * Supports ASCII word/code tokens, CJK unigrams/bigrams/trigrams, and optional
 * synonym-cluster concept projection for offline testing.
 */
export class HashEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string;
  readonly dimensions: number;
  private readonly synonymGroups: ReadonlyArray<readonly string[]>;

  constructor(options: HashEmbeddingProviderOptions = {}) {
    const dimensions = options.dimensions ?? 128;
    if (!Number.isInteger(dimensions) || dimensions <= 0) {
      throw new RangeError(`dimensions must be a positive integer, got ${dimensions}`);
    }
    this.modelId = options.modelId ?? 'hash-embed-v1';
    this.dimensions = dimensions;
    this.synonymGroups = (options.synonymGroups ?? []).map((group) =>
      group.map((term) => term.toLowerCase().trim()).filter((term) => term.length > 0)
    );
  }

  async embedTexts(texts: readonly string[], signal?: AbortSignal): Promise<Float32Array[]> {
    if (signal?.aborted) {
      throw new EmbeddingProviderError('HashEmbeddingProvider request was aborted.');
    }
    return texts.map((text) => this.project(text));
  }

  private project(text: string): Float32Array {
    const vec = new Float32Array(this.dimensions);
    const normalized = text.toLowerCase().trim();
    if (normalized.length === 0) {
      return vec;
    }

    const addFeature = (feature: string, weight: number): void => {
      // Two independent signed random projections to reduce bucket collisions
      const h1 = fnv1a32(feature, 0x811c9dc5);
      const h2 = fnv1a32(feature, 0x9e3779b9);
      const idx1 = h1 % this.dimensions;
      const sign1 = (h2 & 1) === 0 ? 1 : -1;
      vec[idx1] = (vec[idx1] ?? 0) + sign1 * weight;

      const idx2 = h2 % this.dimensions;
      const sign2 = ((h1 >>> 1) & 1) === 0 ? 1 : -1;
      vec[idx2] = (vec[idx2] ?? 0) + sign2 * (weight * 0.5);
    };

    // 1. ASCII words & compound codes (e.g. SEC-2026-04, iso-27701)
    const asciiMatches = normalized.match(/[a-z0-9]+(?:[-_.][a-z0-9]+)*/g) ?? [];
    for (const token of asciiMatches) {
      addFeature(`w:${token}`, 2.0);
      if (token.includes('-') || token.includes('_') || token.includes('.')) {
        for (const part of token.split(/[-_.]+/)) {
          if (part.length >= 2) {
            addFeature(`p:${part}`, 0.75);
          }
        }
      }
      if (token.length >= 4) {
        for (let i = 0; i <= token.length - 3; i += 1) {
          addFeature(`g3:${token.slice(i, i + 3)}`, 0.45);
        }
      }
    }

    // 2. CJK runs (unigrams, bigrams, trigrams)
    const cjkMatches = normalized.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g) ?? [];
    for (const run of cjkMatches) {
      for (let i = 0; i < run.length; i += 1) {
        const ch = run[i];
        if (ch) {
          addFeature(`c1:${ch}`, 0.55);
        }
        if (i + 2 <= run.length) {
          addFeature(`c2:${run.slice(i, i + 2)}`, 1.8);
        }
        if (i + 3 <= run.length) {
          addFeature(`c3:${run.slice(i, i + 3)}`, 1.25);
        }
      }
    }

    // 3. Optional synonym cluster projection
    for (let g = 0; g < this.synonymGroups.length; g += 1) {
      const group = this.synonymGroups[g];
      if (!group) {
        continue;
      }
      for (const term of group) {
        if (normalized.includes(term)) {
          addFeature(`__syn_cluster_${g}`, 4.5);
          break;
        }
      }
    }

    return l2Normalize(vec);
  }
}
