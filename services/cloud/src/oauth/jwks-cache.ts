import type { JsonWebKey } from 'node:crypto';
import { CloudHttpError, type CloudFetchLike } from '../types.js';

interface CachedJwks {
  keys: JsonWebKey[];
  fetchedAt: number;
}

export class JwksCache {
  private readonly fetchImpl: CloudFetchLike;
  private readonly cache = new Map<string, CachedJwks>();
  private readonly inflight = new Map<string, Promise<JsonWebKey[]>>();

  constructor(fetchImpl: CloudFetchLike) {
    this.fetchImpl = fetchImpl;
  }

  async getKeys(url: string, forceRefresh = false): Promise<JsonWebKey[]> {
    const now = Date.now();
    const cached = this.cache.get(url);
    if (!forceRefresh && cached && now - cached.fetchedAt < 3_600_000) {
      return cached.keys;
    }

    const pending = this.inflight.get(url);
    if (!forceRefresh && pending) {
      return pending;
    }

    const fetchPromise = this.fetchFreshKeys(url).finally(() => {
      if (this.inflight.get(url) === fetchPromise) {
        this.inflight.delete(url);
      }
    });
    this.inflight.set(url, fetchPromise);
    return fetchPromise;
  }

  private async fetchFreshKeys(url: string): Promise<JsonWebKey[]> {
    const res = await this.fetchImpl(url, {
      method: 'GET',
      signal: AbortSignal.timeout(10_000)
    });
    if (!res.ok) {
      throw new CloudHttpError(
        502,
        'jwks_fetch_failed',
        `Failed to fetch JWKS from ${url}: HTTP ${res.status}`
      );
    }
    const data = (await res.json()) as { keys?: unknown };
    if (!Array.isArray(data.keys)) {
      throw new CloudHttpError(502, 'jwks_invalid', `Invalid JWKS payload from ${url}`);
    }
    const keys = data.keys as JsonWebKey[];
    this.cache.set(url, { keys, fetchedAt: Date.now() });
    return keys;
  }
}
